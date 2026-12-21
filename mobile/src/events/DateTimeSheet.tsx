import { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { formatFullDate, monthName } from "../../../next-app/lib/dates";
import calendarMessages from "../../../next-app/lib/i18n/messages/cCalendar";
import { Sheet } from "../ui/Sheet";
import { useTheme, type Theme } from "../ui/theme";
import { Button } from "../ui/Button";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/eventForm";
import { Ionicons } from "../ui/icons";
import { Text } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { minuteChoices, monthGrid, shiftMonth } from "./formRules";

const pad = (n: number) => String(n).padStart(2, "0");
const ROW = 44;

/**
 * A DATE AND TIME, PICKED IN A SHEET (OSO-1268): the web's `datetime-local`
 * and `time` inputs, in JS so it ships without a store build. A month,
 * Monday first, with ‹ › for the others; under it the hour and the minute
 * (every five, and the value's own), 24-hour. `mode: "time"` is the clock
 * alone, for an end on the start's day. Values are the inputs' strings:
 * "2026-10-10T18:00" and "18:00" (next-app/lib/eventDates.ts).
 *
 * The hour and the minute are wheels: the row in the middle IS the value, so
 * a clock that already shows the right time can be taken as it is (Niels,
 * OSO-1494: it showed a time that Færdig would not take until tapped).
 * Færdig (beside the title) hands the value back once there is a day (the
 * clock always has a time); `clearable` adds Ryd, for the optional end. With
 * nothing picked it opens at `near` (the end: the start's month, the hour
 * after the start's), else at today and the hour it is now, :00.
 */
export function DateTimeSheet({
  open,
  mode,
  value,
  title,
  clearable,
  near,
  marked,
  onClose,
  onPick,
}: {
  open: boolean;
  /** "date" (OSO-1283's "Indtil") picks a day alone: "YYYY-MM-DD". */
  mode: "datetime" | "time" | "date";
  value: string;
  title: string;
  clearable?: boolean;
  /** Where an empty picker opens: a day ("YYYY-MM-DD") and an hour. */
  near?: { day?: string; hour?: number };
  /** A day to show beside the choice, with what it is: Begivenheder's Fra day under "Til dato" (OSO-2357). */
  marked?: { day: string; label: string };
  onClose: () => void;
  onPick: (value: string) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} maxHeightRatio={0.92} dropsCaret>
      {/* Mounted per opening, so it starts from the value every time. */}
      {open ? <Picker mode={mode} value={value} title={title} clearable={clearable} near={near} marked={marked} onPick={(v) => { onPick(v); onClose(); }} /> : null}
    </Sheet>
  );
}

function Picker({ mode, value, title, clearable, near, marked, onPick }: { mode: "datetime" | "time" | "date"; value: string; title: string; clearable?: boolean; near?: { day?: string; hour?: number }; marked?: { day: string; label: string }; onPick: (value: string) => void }) {
  const t = useTheme();
  const tm = useT(m);
  const tcal = useT(calendarMessages);
  const locale = useLocale();
  const clock = mode === "time" ? value : value.slice(11, 16);
  const [day, setDay] = useState<string | null>(mode !== "time" && value ? value.slice(0, 10) : null);
  const now = new Date();
  const [hour, setHour] = useState(() => (clock ? Number(clock.slice(0, 2)) : (near?.hour ?? now.getHours())));
  const [minute, setMinute] = useState(() => (clock ? Number(clock.slice(3, 5)) : 0));
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const [shown, setShown] = useState(() => {
    const at = day ?? near?.day ?? today;
    return { year: Number(at.slice(0, 4)), month: Number(at.slice(5, 7)) };
  });
  const complete = mode === "time" || day !== null;
  const result = () => {
    const time = `${pad(hour)}:${pad(minute)}`;
    return mode === "date" ? (day ?? "") : mode === "time" ? time : `${day}T${time}`;
  };
  const label = (d: string) => formatFullDate(`${d}T12:00:00`, locale);
  const heading = monthName(shown.month, locale);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={{ paddingBottom: 8 }} bounces={false}>
      {/* The title, and its buttons at its right as an iOS sheet has them, so they are in view on a small phone. */}
      <View style={styles.head}>
        <Text accessibilityRole="header" style={{ color: t.text, fontSize: 17, fontWeight: "600", flex: 1 }}>
          {title}
        </Text>
        {clearable && value ? (
          <Button label={tm.clear} variant="secondary" onPress={() => onPick("")} />
        ) : null}
        <Button label={tm.done} onPress={() => complete && onPick(result())} disabled={!complete} />
      </View>
      {mode !== "time" && (
        <View style={styles.month}>
          <View style={styles.monthHead}>
            <Arrow t={t} icon="chevron-back" label={tcal.previousMonth} onPress={() => setShown(shiftMonth(shown.year, shown.month, -1))} />
            <LiveText changesOnly accessibilityRole="header" style={{ color: t.text, fontSize: 17, fontWeight: "600" }}>
              {`${heading[0].toUpperCase()}${heading.slice(1)} ${shown.year}`}
            </LiveText>
            <Arrow t={t} icon="chevron-forward" label={tcal.nextMonth} onPress={() => setShown(shiftMonth(shown.year, shown.month, 1))} />
          </View>
          <View style={styles.week} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            {tcal.dayNamesShort().map((d) => (
              <Text key={d} style={[styles.weekday, { color: t.muted }]}>
                {d}
              </Text>
            ))}
          </View>
          {monthGrid(shown.year, shown.month).map((week, w) => (
            <View key={w} style={styles.week}>
              {week.map((d, i) =>
                d === null ? (
                  <View key={i} style={styles.cell} />
                ) : (
                  <Pressable
                    key={d}
                    onPress={() => setDay(d)}
                    accessibilityRole="button"
                    accessibilityLabel={[label(d), d === today && tcal.today, d === marked?.day && marked.label].filter(Boolean).join(", ")}
                    accessibilityState={{ selected: d === day }}
                    style={styles.cell}
                  >
                    <View style={[styles.dayDot, d === day ? { backgroundColor: t.primary } : d === marked?.day ? { backgroundColor: t.primaryMuted, borderWidth: 2, borderColor: t.primaryBorder } : d === today && { borderWidth: 1, borderColor: t.primary }]}>
                      <Text style={{ color: d === day ? t.primaryText : d === marked?.day ? t.primary : t.text, fontSize: 16, fontWeight: d === today || d === marked?.day ? "600" : "400" }}>{Number(d.slice(8))}</Text>
                    </View>
                  </Pressable>
                ),
              )}
            </View>
          ))}
        </View>
      )}

      {mode !== "date" && (
      <View style={styles.clock}>
        {/* Nothing picked: it opens at `near`, or the hour it is now, as a phone's own clock picker does. */}
        <Column t={t} label={tm.hour} items={Array.from({ length: 24 }, (_, i) => i)} value={hour} onPick={setHour} />
        <View style={styles.colon} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <Text style={{ color: t.muted, fontSize: 22, fontWeight: "600" }}>:</Text>
        </View>
        <Column t={t} label={tm.minute} items={minuteChoices(minute)} value={minute} onPick={setMinute} />
      </View>
      )}
    </ScrollView>
  );
}

function Arrow({ t, icon, label, onPress }: { t: Theme; icon: "chevron-back" | "chevron-forward"; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={6} style={styles.arrow}>
      <Ionicons name={icon} size={22} color={t.primary} />
    </Pressable>
  );
}

/**
 * One wheel: three rows in view, the middle one the value, under a band. It
 * snaps a row at a time and takes whatever stops in the middle; a tap on a
 * row takes it and turns it to the middle.
 */
function Column({ t, label, items, value, onPick }: { t: Theme; label: string; items: number[]; value: number; onPick: (n: number) => void }) {
  const at = Math.max(0, items.indexOf(value));
  const list = useRef<ScrollView>(null);
  const settle = (y: number) => {
    const n = items[Math.min(items.length - 1, Math.max(0, Math.round(y / ROW)))]!;
    if (n !== value) onPick(n);
  };
  return (
    <View style={{ flex: 1 }}>
      <Text style={[styles.columnLabel, { color: t.muted }]}>{label}</Text>
      <View style={[styles.column, { borderColor: t.border }]}>
        <View pointerEvents="none" style={[styles.band, { backgroundColor: t.primaryMuted }]} />
        <ScrollView
          keyboardShouldPersistTaps="handled"
          ref={list}
          nestedScrollEnabled
          snapToInterval={ROW}
          decelerationRate="fast"
          // A row above the first and below the last, so either can stand in the middle.
          contentContainerStyle={{ paddingVertical: ROW }}
          // Turned to the value once laid out (Android ignores `contentOffset`).
          onContentSizeChange={() => list.current?.scrollTo({ y: at * ROW, animated: false })}
          onScrollEndDrag={(e) => settle(e.nativeEvent.contentOffset.y)}
          onMomentumScrollEnd={(e) => settle(e.nativeEvent.contentOffset.y)}
          showsVerticalScrollIndicator={false}
        >
          {items.map((n, i) => (
            <Pressable
              key={n}
              onPress={() => {
                list.current?.scrollTo({ y: i * ROW, animated: true });
                onPick(n);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${label} ${pad(n)}`}
              accessibilityState={{ selected: n === value }}
              style={styles.choice}
            >
              <Text style={{ color: n === value ? t.primary : t.text, fontSize: 18, fontWeight: n === value ? "600" : "400" }}>{pad(n)}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  month: { paddingHorizontal: 16 },
  monthHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  arrow: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  week: { flexDirection: "row" },
  weekday: { flex: 1, textAlign: "center", fontSize: 13, fontWeight: "500", paddingVertical: 4 },
  cell: { flex: 1, height: ROW, alignItems: "center", justifyContent: "center" },
  dayDot: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  head: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingBottom: 8 },
  clock: { flexDirection: "row", alignItems: "flex-end", gap: 12, paddingHorizontal: 24, marginTop: 8 },
  colon: { height: ROW * 3, justifyContent: "center" },
  columnLabel: { fontSize: 13, fontWeight: "500", textAlign: "center", marginBottom: 4 },
  column: { height: ROW * 3, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: "hidden" },
  band: { position: "absolute", left: 0, right: 0, top: ROW, height: ROW },
  choice: { height: ROW, alignItems: "center", justifyContent: "center" },
});
