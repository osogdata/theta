"use client";

import { useState } from "react";
import Link from "next/link";
import { flatEvents, useV1EventWindow, useV1Events } from "@/lib/hooks/useEvents";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { EventCard } from "@/components/EventCard";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { CalendarView } from "@/components/CalendarView";
import { NOT_READY_CLASS, READY_TRANSITION_CLASS } from "@/components/ui/notReady";
import { Card } from "@/components/ui/Card";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import { Segmented } from "@/components/ui/Segmented";
import groupsMessages from "@/lib/i18n/messages/groups";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { SECTION_PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * ONE COLLECTION, FOUR LEGACY LISTINGS (§2.8 #66-68)
 *
 * `GET /theta/events`, `/theta/events/public`, `/theta/groups/:id/events` and
 * the `?year=&month=` calendar mode are `GET /events` with `?group=`, `?from=`,
 * `?to=` and `?past=`. The calendar asks for the month it draws — an ISO
 * WINDOW, so a week view would cost nothing — instead of a bespoke mode.
 *
 * THE "MINE / OFFENTLIGE" TOGGLE IS GONE, and it is a deliberate narrowing
 * rather than an oversight — see `blockedOn`. Legacy `/theta/events` was
 * "everything I may see" and `/theta/events/public` was "events not marked
 * private"; v1's `/events` is the first of those and has no filter for the
 * second, so the toggle had one arm left to point at. Anonymous callers are
 * unaffected: a signed-out viewer only ever saw the public slice, and
 * `eventVisible` still gives exactly that.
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

/**
 * BEGIVENHEDER. Before it arrives, `EventsLoading` stands in for it: its head,
 * then the loader where the list lands.
 */
export function EventsView() {
  const t = useT(m);
  const tg = useT(groupsMessages);
  useTitle(t.heading);
  const { data: currentUser, isLoading: userLoading } = useCurrentUser();
  const [showPast, setShowPast] = useState(false);

  const [displayMode, setDisplayMode] = useState<"list" | "calendar">("list");

  const now = new Date();
  const [calYear, setCalYear] = useState(now.getFullYear());
  const [calMonth, setCalMonth] = useState(now.getMonth() + 1);

  const isCal = displayMode === "calendar";

  const listQuery = useV1Events({ past: showPast }, { enabled: !isCal });
  const events = flatEvents(listQuery.data);
  const isLoading = listQuery.isLoading;
  // The first list comes with its switch: until then, under the page's
  // title, nothing for a second, then the loader (2026-10-23). Kommende ⇄
  // Tidligere after that is a new wait, with its own second.
  const first = useLoadGate(!isLoading || isCal, { once: true });
  const gate = useLoadGate(!isLoading);

  // THE WHOLE MONTH, not its first page — see `useV1EventWindow`. This asked
  // for `limit: 100` and never walked the cursor, so a month with more than a
  // hundred events drew empty days at the end of it and looked right.
  const calQuery = useV1EventWindow(monthWindow(calYear, calMonth), { enabled: isCal });
  const calEvents = calQuery.data ?? [];
  const calLoading = calQuery.isLoading;

  return (
    <Card className="p-4 sm:p-6">
      <EventsHead
        displayMode={displayMode}
        onDisplayMode={setDisplayMode}
        signedIn={currentUser ? true : userLoading ? undefined : false}
      />

      {displayMode === "calendar" && (
        <CalendarView
          events={calEvents}
          year={calYear}
          month={calMonth}
          onMonthChange={(y, m) => {
            setCalYear(y);
            setCalMonth(m);
          }}
          isLoading={calLoading}
        />
      )}

      {displayMode === "list" && !first.show && <Loader />}

      {displayMode === "list" && first.show && (
        <div className={first.fade ? "animate-arrive" : undefined}>
          {/* Which events: the same grey switch as a group's Begivenheder tab. */}
          <Segmented
            label={tg.showWhichEvents}
            value={showPast ? "past" : "upcoming"}
            onChange={(v) => setShowPast(v === "past")}
            options={[
              { value: "upcoming", label: t.upcoming },
              { value: "past", label: t.past },
            ]}
            className="mb-4"
          />

          {!gate.show && <Loader />}

          {gate.show && events.length > 0 && (
            <>
              <div className={`grid gap-4 sm:grid-cols-2${gate.fade ? " animate-arrive" : ""}`}>
                {events.map((event) => (
                  <EventCard key={event.id} event={event} />
                ))}
              </div>
              {/* Cursor paging (§1.3) — the old list asked for `?page=1` and
                  had no way to ask for the second one. */}
              {listQuery.hasNextPage && (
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

          {gate.show && events.length === 0 && (
            <div className="text-center py-12">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="mx-auto text-subtle-foreground mb-4">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
              <h2 className="text-lg font-semibold text-foreground mb-1">
                {showPast ? t.noPastHeading : t.noUpcomingHeading}
              </h2>
              <p className="text-sm text-muted-foreground">
                {showPast ? t.noPast : t.noUpcoming}
              </p>
            </div>
          )}
        </div>
      )}

    </Card>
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
      <EventsHead displayMode="list" />
      <Loader />
    </Card>
  );
}

/**
 * The page's title, its line, the list/calendar switch and "Opret
 * begivenhed". Without `onDisplayMode` they are drawn but not live (`inert`);
 * `signedIn` undefined is the session still loading.
 */
function EventsHead({
  displayMode,
  onDisplayMode,
  signedIn,
}: {
  displayMode: "list" | "calendar";
  onDisplayMode?: (mode: "list" | "calendar") => void;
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
          {t.intro}
        </p>
      </div>
      <div className="flex items-center gap-2" inert={!onDisplayMode || undefined}>
        {/* The same grey switch as every other "how to see this list"
            (`ui/Segmented`), with pictures for names. */}
        <Segmented
          label={t.viewAs}
          value={displayMode}
          onChange={onDisplayMode ?? (() => {})}
          options={[
            {
              value: "list",
              label: t.listView,
              icon: (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              ),
            },
            {
              value: "calendar",
              label: t.calendarView,
              icon: (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
              ),
            },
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
