import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import { locationLabel, searchLocations } from "../../../next-app/lib/locations";
import { useDebounced } from "../group/ui";
import { INTL_TAG } from "../i18n/core";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/eventFilters";
import { Ionicons } from "../ui/icons";
import { CARD_INSET } from "../ui/layout";
import { LiveText } from "../ui/LiveText";
import { SearchField } from "../ui/SearchField";
import { Segmented } from "../ui/Segmented";
import { Sheet } from "../ui/Sheet";
import { DrawerPressable } from "../ui/SheetRow";
import { SortButton } from "../ui/SortButton";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { DateTimeSheet } from "./DateTimeSheet";
import { DISTANCES, isAround, listSort, TIMES, type EventFilters, type EventSort, type Place, type TimeChoice, type Within } from "./filters";

const SORTS: readonly EventSort[] = ["soonest", "nearest"];
/** Towns and areas from the app's own list, above the addresses (the web's AREA_HITS). */
const AREA_HITS = 5;

/**
 * BEGIVENHEDER'S FILTERS (OSO-2357, decision 12): under Alle | Mine, a Sted
 * chip and a Tid chip, each opening a drawer, and the order once there is a
 * place to be near. A chip's words say what the list is narrowed to
 * ("Aarhus C, 10 km", "Næste 7 dage"); a chosen one is drawn in the brand
 * colour as well, never by its fill alone. No map and no "Nær mig" in the
 * app yet: both need native modules, so they come with a store build.
 *
 * `place` is what the list is around in fact: around the profile area only
 * when the member has one narrow enough (`usableArea`), named by `area`.
 */
export function EventFilterBar({
  filters,
  place,
  area,
  onChange,
}: {
  filters: EventFilters;
  place: Place | null;
  /** The member's profile area by name ("2200 København N"), when it is one to search around. */
  area: string | null;
  onChange: (next: EventFilters) => void;
}) {
  const tm = useT(m);
  const locale = useLocale();
  const [sheet, setSheet] = useState<"place" | "time" | null>(null);
  const [datesStep, setDatesStep] = useState<"from" | "to" | null>(null);
  const [firstDay, setFirstDay] = useState("");
  // The Til drawer closed by a pick, not dismissed (a dismissal keeps the Fra day, from it on).
  const toPicked = useRef(false);

  // The place's name and the distance apart, so a long name is cut short and the distance never is.
  const placeName = place === null ? null : place.kind === "unplaced" ? tm.unplaced : place.kind === "point" ? place.label : (area ?? tm.profileArea);
  const km = isAround(place) ? tm.km(filters.within) : null;
  const placeText = placeName && km ? tm.placeAround(placeName, filters.within) : placeName;
  const timeText = filters.time === "dates" && filters.dates ? dateSpanText(filters.dates, locale, tm) : tm.timeChoice(filters.time);

  return (
    <>
      {/* Two rows that never trade places: Sted on its own, then Tid and the order. A chip that
          changes its words changes only its own width. */}
      <View style={styles.row}>
        <FilterChip
          icon="location-outline"
          label={placeName ?? tm.everywhere}
          suffix={km ? `, ${km}` : undefined}
          name={tm.placeName(placeText ?? tm.everywhere)}
          chosen={placeText !== null}
          expanded={sheet === "place"}
          onPress={() => setSheet("place")}
        />
      </View>
      <View style={styles.row}>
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
            <SortButton
              sort={listSort({ ...filters, place })}
              options={SORTS}
              onChange={(sort) => onChange({ ...filters, sortPick: sort })}
              // Under Tidligere the list runs backwards: its time order is the newest first.
              label={(key) => (key === "soonest" && filters.time === "past" ? tm.newestFirst : tm.sort(key))}
              name={tm.sortName}
              named
            />
          </View>
        )}
      </View>

      <Sheet open={sheet === "place"} onClose={() => setSheet(null)} maxHeightRatio={0.92}>
        {sheet === "place" ? (
          <PlacePicker
            filters={filters}
            place={place}
            area={area}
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
          <DrawerTitle>{tm.time}</DrawerTitle>
          {TIMES.map((key) => (
            <ChoiceRow
              key={key}
              label={tm.timeChoice(key)}
              detail={key === "dates" && filters.time === "dates" && filters.dates ? dateSpanText(filters.dates, locale, tm) : undefined}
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
          toPicked.current = false;
          setDatesStep("to");
        }}
      />
      <DateTimeSheet
        open={datesStep === "to"}
        mode="date"
        title={tm.toDate}
        value={filters.dates && filters.dates.from === firstDay ? (filters.dates.to ?? "") : ""}
        near={{ day: firstDay }}
        marked={firstDay ? { day: firstDay, label: tm.fromDate } : undefined}
        onClose={() => {
          setDatesStep((s) => (s === "to" ? null : s));
          // Dismissed: the Fra day stands, with no last day.
          if (datesStep === "to" && !toPicked.current) onChange({ ...filters, time: "dates", dates: { from: firstDay, to: null } });
          toPicked.current = true;
        }}
        onPick={(day) => {
          toPicked.current = true;
          const [from, to] = firstDay <= day ? [firstDay, day] : [day, firstDay];
          onChange({ ...filters, time: "dates", dates: { from, to } });
        }}
      />
    </>
  );
}

/**
 * "20. dec. til 24. dec.", "Fra 20. dec.": the days as the phone's language
 * writes a short date, with the year when one of them is not this year's.
 */
function dateSpanText(dates: { from: string; to: string | null }, locale: keyof typeof INTL_TAG, tm: { dateSpan: (from: string, to: string) => string; dateFrom: (from: string) => string }) {
  const thisYear = new Date().getFullYear().toString();
  const otherYear = dates.from.slice(0, 4) !== thisYear || (dates.to !== null && dates.to.slice(0, 4) !== thisYear);
  const fmt = new Intl.DateTimeFormat(INTL_TAG[locale], { day: "numeric", month: "short", ...(otherYear ? { year: "numeric" } : {}), timeZone: "UTC" });
  const day = (d: string) => fmt.format(new Date(`${d}T12:00:00Z`));
  return dates.to === null ? tm.dateFrom(day(dates.from)) : tm.dateSpan(day(dates.from), day(dates.to));
}

function FilterChip({
  icon,
  label,
  suffix,
  name,
  chosen,
  expanded,
  onPress,
}: {
  icon: "location-outline" | "time-outline";
  label: string;
  /** Kept whole when the label is cut short: ", 10 km". */
  suffix?: string;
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
      <View style={styles.chipWords}>
        <Text numberOfLines={1} style={{ color: ink, fontSize: 15, fontWeight: chosen ? "600" : "500", flexShrink: 1 }}>
          {label}
        </Text>
        {suffix ? <Text style={{ color: ink, fontSize: 15, fontWeight: "600" }}>{suffix}</Text> : null}
      </View>
      <Ionicons name="chevron-down" size={16} color={ink} />
    </Pressable>
  );
}

/** A drawer's title, aligned with its rows and the date drawer's title. */
function DrawerTitle({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
      {children}
    </Text>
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
 * THE STED DRAWER: search a town, a postnummer or a kommune (the app's own
 * list, at once) or an address (the server's `/places/search`, under them);
 * above the search Overalt (OSO-2360) and the profile area when the member has
 * one the server can search around; then the distance. Picking a place closes
 * it; the distance changes the list as it is tapped.
 */
function PlacePicker({
  filters,
  place,
  area,
  onChange,
  onDone,
}: {
  filters: EventFilters;
  place: Place | null;
  area: string | null;
  onChange: (next: EventFilters) => void;
  onDone: (next: EventFilters) => void;
}) {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const locale = useLocale();
  const [q, setQ] = useState("");
  const typed = useDebounced(q.trim(), 300);
  // Towns, postnumre and kommuner from the list the app carries, at once (as the web's
  // PlacePicker); a region is too wide for "10 km around". Addresses from the server under them.
  const areas = useMemo(
    () => (q.trim().length < 2 ? [] : searchLocations(q, AREA_HITS * 2).filter((a) => a.type === "postnummer" || a.type === "kommune").slice(0, AREA_HITS)),
    [q],
  );
  const search = useQuery({
    queryKey: ["places-search", typed],
    enabled: typed.length >= 2,
    queryFn: async () => (await api.searchPlaces(typed)).data ?? [],
    staleTime: 60_000,
    retry: false,
  });
  const hits = typed.length >= 2 ? (search.data ?? []) : [];
  const count = areas.length + hits.length;
  const settled = typed === q.trim() && !search.isFetching;
  // Said as it changes, the number of hits too: a screen reader hears that the rows came. The
  // address search failing (none configured, the provider down) leaves the towns, with a quiet line.
  const status =
    q.trim().length < 2 ? null : search.isError ? tm.addressesDown : !settled ? (count ? tm.hits(count) : tm.searching) : count === 0 ? tm.noHits : tm.hits(count);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={styles.rows} bounces={false}>
      <DrawerTitle>{tm.place}</DrawerTitle>
      {/* The two choices that need no search, as rows with a ✓ like every other place. */}
      <PlaceChoice icon="earth-outline" label={tm.everywhere} chosen={place === null} onPress={() => onDone({ ...filters, place: null })} />
      {area ? (
        <PlaceChoice icon="home-outline" label={tm.profileArea} detail={area} chosen={place?.kind === "profile"} onPress={() => onDone({ ...filters, place: { kind: "profile" } })} />
      ) : null}
      <SearchField value={q} onChangeText={setQ} placeholder={tm.searchPlace} style={{ marginHorizontal: 12 }} maxLength={100} />
      {status ? (
        <LiveText accessibilityLiveRegion="polite" style={[styles.status, { color: t.muted }]}>
          {status}
        </LiveText>
      ) : null}
      {areas.map((a) => {
        const label = locationLabel(a, locale);
        return (
          <PlaceChoice
            key={a.token}
            label={label}
            chosen={place?.kind === "point" && place.area === a.token}
            // Around its centre, as the web sends a town from its list.
            onPress={() => onDone({ ...filters, place: { kind: "point", lat: a.lat, lng: a.lon, label, area: a.token } })}
          />
        );
      })}
      {hits.map((hit) => (
        <PlaceChoice
          key={`${hit.label}|${hit.point.lat}|${hit.point.lng}`}
          label={hit.label}
          chosen={place?.kind === "point" && !place.area && place.label === hit.label}
          onPress={() => onDone({ ...filters, place: { kind: "point", lat: hit.point.lat, lng: hit.point.lng, label: hit.label } })}
        />
      ))}

      {/* A distance from somewhere: not under Overalt. */}
      {isAround(place) && (
        <>
          <Text style={[styles.label, { color: t.text }]}>{tm.distance}</Text>
          <Segmented
            options={DISTANCES.map((km) => ({ key: String(km), label: tm.km(km) }))}
            value={String(filters.within)}
            onChange={(km) => onChange({ ...filters, within: Number(km) as Within })}
            accessibilityLabel={tm.distance}
            fill
            style={{ marginHorizontal: 12 }}
          />
        </>
      )}
    </ScrollView>
  );
}

function PlaceChoice({ icon = "location-outline", label, detail, chosen, onPress }: { icon?: "location-outline" | "home-outline" | "earth-outline"; label: string; detail?: string; chosen: boolean; onPress: () => void }) {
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
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: CARD_INSET, marginTop: 8 },
  // As wide as its words, up to the row, where the place is cut and its distance kept.
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, flexShrink: 1, paddingHorizontal: 14, borderRadius: 22, borderWidth: 1 },
  chipWords: { flexDirection: "row", flexShrink: 1 },
  sort: { marginLeft: "auto" },
  rows: { paddingHorizontal: 8, paddingBottom: 16 },
  choice: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12 },
  check: { width: 22 },
  // Everything in the drawers starts 20 in, as the date drawer's title does.
  title: { fontSize: 17, fontWeight: "600", marginHorizontal: 12, marginTop: 12, marginBottom: 12 },
  status: { fontSize: 14, marginHorizontal: 12, marginVertical: 8 },
  label: { fontSize: 15, fontWeight: "600", marginHorizontal: 12, marginTop: 16 },
  note: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, marginHorizontal: CARD_INSET, paddingVertical: 16 },
  noteButton: { minHeight: 44, justifyContent: "center" },
});
