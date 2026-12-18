"use client";

import { useId } from "react";
import { Segmented } from "@/components/ui/Segmented";
import { Select } from "@/components/ui/Select";
import { Input } from "@/components/ui/Input";
import { cn } from "@/components/ui/cn";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";
import type { MyPosition } from "@/lib/hooks/useMyPosition";
import { effectiveSort, TIME_CHIPS, type BegivenhederState, type EventSort, type TimeChip, type Whose } from "@/lib/begivenhederUrl";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import { FilterMenu } from "./FilterMenu";
import { PlacePicker } from "./PlacePicker";

const TICK = (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

/**
 * BEGIVENHEDER'S FILTERS (OSO-2357), over Liste, Kort and Kalender alike:
 *
 *     [Alle | Mine]  [⌖ Aarhus C, 10 km]  Sortér [Nærmest]
 *     (I dag) (I weekenden) (Næste 7 dage) (Næste 30 dage) (✓ Alle kommende) (Tidligere) (Vælg datoer)
 *
 * On a phone the chips are one button that opens them, as Sted does, and
 * Sted and Sortér share a row, so the filters take two rows, not six:
 *
 *     [Alle | Mine]  [Alle kommende ▾]
 *     [⌖ Aarhus C, 10 km ▾]  Sortér [Nærmest]
 *
 * Kort takes the time only: no Alle / Mine, Sted or order there (OSO-2360).
 * Alle / Mine for a member only; the order only once there is a place to be
 * near, starting on Nærmest (`effectiveSort`); the time not in Kalender, whose month is its time. A chosen chip
 * carries a tick and an edge as well as its fill, and Windows high contrast's
 * selection colours (`CHOSEN_FILL`).
 */
export function EventFilters({
  state,
  signedIn,
  placeName,
  placed,
  position,
  onChange,
  onNearMe,
}: {
  state: BegivenhederState;
  signedIn: boolean;
  /** What the place is called on its button; `null` is all of Denmark. */
  placeName: string | null;
  /** Whether the results are measured from a place (Nærmest makes sense). */
  placed: boolean;
  position: MyPosition;
  onChange: (patch: Partial<BegivenhederState>) => void;
  onNearMe: (done: () => void) => void;
}) {
  const t = useT(m);
  const ids = useId();
  const calendar = state.view === "calendar";
  // Kort is every event in the time (OSO-2360): no Mine, no place, no order there.
  const map = state.view === "map";
  const chooseTime = (time: TimeChip) => onChange({ time, ...(time === "dates" ? {} : { from: null, to: null }) });
  const timeText = t.timeChip(state.time);
  return (
    // `relative`: on a phone the Sted and Tid panels hang under this, at its width (`FilterMenu`).
    <div className="relative mb-5 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {signedIn && !map && (
          <Segmented<Whose>
            label={t.whoseLabel}
            value={state.whose}
            onChange={(whose) => onChange({ whose })}
            options={[
              { value: "all", label: t.whoseAll },
              { value: "mine", label: t.whoseMine },
            ]}
          />
        )}
        {!calendar && (
          <FilterMenu
            className="sm:hidden"
            text={timeText}
            label={t.timeButton(timeText)}
            panelLabel={t.timeLabel}
            active={state.time !== "upcoming"}
          >
            {(close) => (
              <div className="flex flex-col gap-3">
                <TimeChips
                  chosen={state.time}
                  onChoose={(time) => {
                    chooseTime(time);
                    if (time !== "dates") close();
                  }}
                />
                {state.time === "dates" && <DateFields state={state} onChange={onChange} />}
              </div>
            )}
          </FilterMenu>
        )}
        {/* A row of its own on a phone: Sted gives way to Sortér, its text cut short. */}
        {!map && (
          <div className="flex min-w-0 basis-full items-center gap-2 sm:basis-auto">
            <PlacePicker
              place={state.place}
              label={placeName}
              within={state.within}
              signedIn={signedIn}
              position={position}
              onPlace={(place) => onChange({ place, ...(place ? {} : { sort: null }) })}
              onWithin={(within) => onChange({ within })}
              onNearMe={onNearMe}
            />
            {placed && !calendar && (
              <div className="flex shrink-0 items-center gap-2">
                {/* On a phone the select says the order itself ("Nærmest"), and Sted keeps the room. */}
                <label htmlFor={`${ids}-sort`} className="sr-only text-sm text-muted-foreground sm:not-sr-only">
                  {t.sortLabel}
                </label>
                <div className="w-32">
                  <Select id={`${ids}-sort`} value={effectiveSort(state)} onChange={(e) => onChange({ sort: e.target.value as EventSort })}>
                    <option value="soonest">{t.sortSoonest}</option>
                    <option value="nearest">{t.sortNearest}</option>
                  </Select>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {!calendar && (
        <div className="hidden flex-col gap-3 sm:flex">
          <TimeChips chosen={state.time} onChoose={chooseTime} />
          {state.time === "dates" && <DateFields state={state} onChange={onChange} />}
        </div>
      )}
    </div>
  );
}

function TimeChips({ chosen, onChoose }: { chosen: TimeChip; onChoose: (time: TimeChip) => void }) {
  const t = useT(m);
  return (
    <div role="group" aria-label={t.timeLabel} className="flex flex-wrap gap-2">
      {TIME_CHIPS.map((chip) => (
        <TimeChipButton key={chip} chip={chip} chosen={chosen === chip} onClick={() => onChoose(chip)} />
      ))}
    </div>
  );
}

function DateFields({ state, onChange }: { state: BegivenhederState; onChange: (patch: Partial<BegivenhederState>) => void }) {
  const t = useT(m);
  return (
    <div className="flex flex-wrap items-end gap-3">
      <DateField label={t.fromDate} value={state.from} onChange={(from) => onChange({ from })} />
      <DateField label={t.toDate} value={state.to} onChange={(to) => onChange({ to })} />
    </div>
  );
}

function TimeChipButton({ chip, chosen, onClick }: { chip: TimeChip; chosen: boolean; onClick: () => void }) {
  const t = useT(m);
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-8 items-center gap-1 rounded-full border px-3 py-1 text-[0.8125rem] transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        chosen
          ? `border-primary bg-primary-muted font-semibold text-primary-muted-foreground ${CHOSEN_FILL}`
          : "border-border bg-surface font-medium text-muted-foreground hover:bg-surface-2 hover:text-foreground",
      )}
    >
      {chosen && TICK}
      {t.timeChip(chip)}
    </button>
  );
}

function DateField({ label, value, onChange }: { label: string; value: string | null; onChange: (value: string | null) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <Input id={id} type="date" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} className="w-40" />
    </div>
  );
}
