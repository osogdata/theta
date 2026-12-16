import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import { useDebounced } from "../group/ui";
import { INTL_TAG } from "../i18n/core";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/eventFilters";
import { Button } from "../ui/Button";
import { Ionicons } from "../ui/icons";
import { CARD_INSET } from "../ui/layout";
import { LiveText } from "../ui/LiveText";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Sheet } from "../ui/Sheet";
import { DrawerPressable, SheetTitle } from "../ui/SheetRow";
import { SortButton } from "../ui/SortButton";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { DateTimeSheet } from "./DateTimeSheet";
import type { EventsMeta } from "./api";
import { DISTANCES, isAround, TIMES, type EventFilters, type EventSort, type Place, type TimeChoice, type Within } from "./filters";

type Origin = NonNullable<EventsMeta["origin"]>;
const SORTS: readonly EventSort[] = ["soonest", "nearest"];

/**
 * BEGIVENHEDER'S FILTERS (OSO-2357, decision 12): under Alle | Mine, a Sted
 * chip and a Tid chip, each opening a drawer, and the order once there is a
 * place to be near. A chip's words say what the list is narrowed to
 * ("Aarhus C, 10 km", "Næste 7 dage"); a chosen one is drawn in the brand
 * colour as well, never by its fill alone. No map and no "Nær mig" in the
 * app yet: both need native modules, so they come with a store build.
 *
 * `place` is what the list is around in fact: a profile area the server found
 * unusable is no place (the screen works that out from the answer).
 */
export function EventFilterBar({
  filters,
  place,
  origin,
  onChange,
}: {
  filters: EventFilters;
  place: Place | null;
  /** Where the distances are from, when the server said (the profile area's name). */
  origin: Origin | null;
  onChange: (next: EventFilters) => void;
}) {
  const tm = useT(m);
  const locale = useLocale();
  const [sheet, setSheet] = useState<"place" | "time" | null>(null);
  const [datesStep, setDatesStep] = useState<"from" | "to" | null>(null);
  const [firstDay, setFirstDay] = useState("");

  const placeText =
    place === null
      ? null
      : place.kind === "unplaced"
        ? tm.unplaced
        : tm.placeAround(place.kind === "point" ? place.label : (origin?.label || tm.profileArea), filters.within);
  const timeText = filters.time === "dates" && filters.dates ? dateSpanText(filters.dates, locale, tm.dateSpan) : tm.timeChoice(filters.time);

  return (
    <>
      <View style={styles.row}>
        <FilterChip
          icon="location-outline"
          label={placeText ?? tm.place}
          name={tm.placeName(placeText ?? tm.allOfDenmark)}
          chosen={placeText !== null}
          expanded={sheet === "place"}
          onPress={() => setSheet("place")}
        />
        <FilterChip
          icon="time-outline"
          label={timeText}
          name={tm.timeName(timeText)}
          chosen={filters.time !== "upcoming"}
          expanded={sheet === "time" || datesStep !== null}
          onPress={() => setSheet("time")}
        />
        {isAround(place) && (
          <View style={styles.sort}>
            <SortButton sort={filters.sort} options={SORTS} onChange={(sort) => onChange({ ...filters, sort })} label={tm.sort} name={tm.sortName} />
          </View>
        )}
      </View>

      <Sheet open={sheet === "place"} onClose={() => setSheet(null)} maxHeightRatio={0.92}>
        {sheet === "place" ? (
          <PlacePicker
            filters={filters}
            place={place}
            origin={origin}
            onChange={onChange}
            onDone={(next) => {
              onChange(next);
              setSheet(null);
            }}
          />
        ) : null}
      </Sheet>

      <Sheet open={sheet === "time"} onClose={() => setSheet(null)} maxHeightRatio={0.92}>
        <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={styles.rows} bounces={false}>
          <SheetTitle>{tm.time}</SheetTitle>
          {TIMES.map((key) => (
            <ChoiceRow
              key={key}
              label={tm.timeChoice(key)}
              detail={key === "dates" && filters.time === "dates" && filters.dates ? dateSpanText(filters.dates, locale, tm.dateSpan) : undefined}
              chosen={filters.time === key}
              leadsOn={key === "dates"}
              onPress={() => {
                setSheet(null);
                // Vælg datoer: the app's date drawer, the first day, then the last.
                if (key === "dates") setDatesStep("from");
                else onChange({ ...filters, time: key });
              }}
            />
          ))}
        </ScrollView>
      </Sheet>

      <DateTimeSheet
        open={datesStep === "from"}
        mode="date"
        title={tm.fromDate}
        value={filters.dates?.from ?? ""}
        onClose={() => setDatesStep((s) => (s === "from" ? null : s))}
        onPick={(day) => {
          setFirstDay(day);
          setDatesStep("to");
        }}
      />
      <DateTimeSheet
        open={datesStep === "to"}
        mode="date"
        title={tm.toDate}
        value={filters.dates && filters.dates.from === firstDay ? filters.dates.to : ""}
        near={{ day: firstDay }}
        onClose={() => setDatesStep((s) => (s === "to" ? null : s))}
        onPick={(day) => {
          const [from, to] = firstDay <= day ? [firstDay, day] : [day, firstDay];
          onChange({ ...filters, time: "dates", dates: { from, to } });
        }}
      />
    </>
  );
}

/** "20. dec. til 24. dec.": the days as the phone's language writes a short date. */
function dateSpanText(dates: { from: string; to: string }, locale: keyof typeof INTL_TAG, span: (from: string, to: string) => string) {
  const fmt = new Intl.DateTimeFormat(INTL_TAG[locale], { day: "numeric", month: "short", timeZone: "UTC" });
  const day = (d: string) => fmt.format(new Date(`${d}T12:00:00Z`));
  return span(day(dates.from), day(dates.to));
}

function FilterChip({
  icon,
  label,
  name,
  chosen,
  expanded,
  onPress,
}: {
  icon: "location-outline" | "time-outline";
  label: string;
  name: string;
  chosen: boolean;
  expanded: boolean;
  onPress: () => void;
}) {
  const t = useTheme();
  const ink = chosen ? t.primary : t.text;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ expanded }}
      style={({ pressed }) => [
        styles.chip,
        { backgroundColor: chosen ? t.primaryMuted : t.card, borderColor: chosen ? t.primary : t.inputBorder },
        pressed && { backgroundColor: t.surface },
      ]}
    >
      <Ionicons name={icon} size={18} color={ink} />
      <Text numberOfLines={1} style={{ color: ink, fontSize: 15, fontWeight: chosen ? "600" : "500", flexShrink: 1 }}>
        {label}
      </Text>
      <Ionicons name="chevron-down" size={16} color={ink} />
    </Pressable>
  );
}

/** A choice in a drawer: a ✓ by the chosen one, which is also its state for a screen reader. */
function ChoiceRow({ label, detail, chosen, leadsOn, onPress }: { label: string; detail?: string; chosen: boolean; leadsOn?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <DrawerPressable
      onPress={onPress}
      accessibilityRole={leadsOn ? "button" : "radio"}
      accessibilityState={leadsOn ? { selected: chosen } : { checked: chosen }}
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      style={({ pressed }) => [styles.choice, pressed && { backgroundColor: t.surface }]}
    >
      <View style={styles.check}>{chosen ? <Ionicons name="checkmark" size={22} color={t.primary} /> : null}</View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: chosen ? t.primary : t.text, fontSize: 16, fontWeight: chosen ? "600" : "400" }}>{label}</Text>
        {detail ? <Text style={{ color: t.muted, fontSize: 14, fontWeight: "400" }}>{detail}</Text> : null}
      </View>
      {leadsOn ? <Ionicons name="chevron-forward" size={18} color={t.muted} /> : null}
    </DrawerPressable>
  );
}

/**
 * THE STED DRAWER: search a town or an address (the server's `/places/search`,
 * the web pin picker's), around the profile area when the member has one the
 * server can search around, the distance, and "Vis hele Danmark". Picking a
 * place closes it; the distance changes the list as it is tapped.
 */
function PlacePicker({
  filters,
  place,
  origin,
  onChange,
  onDone,
}: {
  filters: EventFilters;
  place: Place | null;
  origin: Origin | null;
  onChange: (next: EventFilters) => void;
  onDone: (next: EventFilters) => void;
}) {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const [q, setQ] = useState("");
  const typed = useDebounced(q.trim(), 300);
  const search = useQuery({
    queryKey: ["places-search", typed],
    enabled: typed.length >= 2,
    queryFn: async () => (await api.searchPlaces(typed)).data ?? [],
    staleTime: 60_000,
    retry: false,
  });
  // The profile area, asked once while the drawer is up when the list is around something else.
  const profileProbe = useQuery({
    queryKey: ["event-profile-origin"],
    enabled: place?.kind !== "profile",
    queryFn: async () => (await api.filteredEvents({ near: "profile", within: 10, limit: 1 })).meta.origin ?? null,
    staleTime: 10 * 60_000,
  });
  const profile = place?.kind === "profile" ? origin : (profileProbe.data ?? null);
  const hits = typed.length >= 2 ? (search.data ?? []) : [];
  const status =
    typed.length < 2 ? null : search.isError ? tm.searchFailed : search.isFetching && !search.data ? tm.searching : search.data && search.data.length === 0 ? tm.noHits : null;

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={styles.rows} bounces={false}>
      <SheetTitle>{tm.place}</SheetTitle>
      <SearchField value={q} onChangeText={setQ} placeholder={tm.searchPlace} style={{ marginHorizontal: 12 }} maxLength={100} />
      {status ? (
        <LiveText accessibilityLiveRegion="polite" style={[styles.status, { color: t.muted }]}>
          {status}
        </LiveText>
      ) : null}
      {hits.map((hit) => (
        <PlaceChoice
          key={`${hit.label}|${hit.point.lat}|${hit.point.lng}`}
          label={hit.label}
          chosen={place?.kind === "point" && place.label === hit.label}
          onPress={() => onDone({ ...filters, place: { kind: "point", lat: hit.point.lat, lng: hit.point.lng, label: hit.label } })}
        />
      ))}
      {profile ? (
        <PlaceChoice icon="home-outline" label={tm.profileArea} detail={profile.label ?? undefined} chosen={place?.kind === "profile"} onPress={() => onDone({ ...filters, place: { kind: "profile" } })} />
      ) : null}

      <Text style={[styles.label, { color: t.text }]}>{tm.distance}</Text>
      <Segmented
        options={DISTANCES.map((km) => ({ key: String(km), label: tm.km(km) }))}
        value={String(filters.within)}
        onChange={(km) => onChange({ ...filters, within: Number(km) as Within })}
        accessibilityLabel={tm.distance}
        fill
        style={{ marginHorizontal: 12 }}
      />
      {place !== null && (
        <Button label={tm.showAllOfDenmark} variant="secondary" onPress={() => onDone({ ...filters, place: null })} style={styles.clear} />
      )}
    </ScrollView>
  );
}

function PlaceChoice({ icon = "location-outline", label, detail, chosen, onPress }: { icon?: "location-outline" | "home-outline"; label: string; detail?: string; chosen: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <DrawerPressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: chosen }}
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      style={({ pressed }) => [styles.choice, pressed && { backgroundColor: t.surface }]}
    >
      <Ionicons name={icon} size={22} color={chosen ? t.primary : t.text} />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={2} style={{ color: chosen ? t.primary : t.text, fontSize: 16, fontWeight: chosen ? "600" : "400" }}>
          {label}
        </Text>
        {detail ? <Text style={{ color: t.muted, fontSize: 14, fontWeight: "400" }}>{detail}</Text> : null}
      </View>
      {chosen ? <Ionicons name="checkmark" size={22} color={t.primary} /> : null}
    </DrawerPressable>
  );
}

/** Under a place's results: "4 begivenheder uden sted er ikke med." and "Vis dem" (decision 11). */
export function UnplacedNote({ count, onShow }: { count: number | string; onShow: () => void }) {
  const t = useTheme();
  const tm = useT(m);
  return (
    <View style={styles.note}>
      <Text style={{ color: t.muted, fontSize: 14, fontWeight: "400", flexShrink: 1 }}>{tm.unplacedNote(count)}</Text>
      <Pressable onPress={onShow} accessibilityRole="button" accessibilityLabel={tm.showThemName} hitSlop={8} style={styles.noteButton}>
        <Text style={{ color: t.link, fontSize: 14, fontWeight: "600", textDecorationLine: "underline" }}>{tm.showThem}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  // The chips as wide as their words, on a second line when both do not fit: what the list is narrowed to is read in full.
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginHorizontal: CARD_INSET, marginTop: 4 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, maxWidth: "100%", paddingHorizontal: 14, borderRadius: 22, borderWidth: 1 },
  sort: { marginLeft: "auto" },
  rows: { paddingHorizontal: 8, paddingBottom: 16 },
  choice: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12 },
  check: { width: 22 },
  status: { fontSize: 14, marginHorizontal: 20, marginVertical: 8 },
  label: { fontSize: 15, fontWeight: "600", marginHorizontal: 20, marginTop: 16 },
  clear: { marginHorizontal: 12, marginTop: 16 },
  note: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, marginHorizontal: CARD_INSET, paddingVertical: 16 },
  noteButton: { minHeight: 44, justifyContent: "center" },
});
