"use client";

import { use, useState } from "react";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useTitle } from "@/lib/hooks/useTitle";
import { flatEvents, useV1Events } from "@/lib/hooks/useEvents";
import { EventCard } from "@/components/EventCard";
import { LoadGate, Loader, useLoadGate } from "@/components/ui/Loading";
import Link from "next/link";
import { Segmented } from "@/components/ui/Segmented";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { GroupTabHeading } from "@/components/GroupTabHeading";

export default function GroupEventsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const t = useT(m);
  const { slug } = use(params);
  const { data: group } = useV1Group(slug);
  useTitle(group ? t.eventsTitle(group.name) : undefined);
  const [showPast, setShowPast] = useState(false);

  // `?group=<ref>` on the one events collection (§2.14) — addressed by the
  // slug in the URL, so nothing resolves it to an id first (D8).
  const query = useV1Events({ group: slug, past: showPast });
  const events = flatEvents(query.data);
  const isLoading = query.isLoading;

  // Creating an event requires an ACTIVE membership of every named group, and
  // `can.createPost` is the group's own "may I write here" predicate.
  const isMember = group?.can.createPost ?? false;
  // The tab, its switch and "Opret" included, comes with its first list.
  const arrival = useLoadGate(!isLoading, { once: true });

  // Never a blank between the route's loader and the page's.
  if (!group) return <Loader />;
  if (!arrival.show) return <Loader />;

  return (
    <div className={arrival.fade ? "animate-arrive" : undefined}>
      <GroupTabHeading tab="tabEvents" />
      <div className="flex items-center justify-between gap-3 mb-4">
        {/* A view of the same list, under the group's tabs: a segmented
            control, not a second row of tabs (`ui/Segmented`). */}
        <Segmented
          label={t.showWhichEvents}
          value={showPast ? "past" : "upcoming"}
          onChange={(v) => setShowPast(v === "past")}
          options={[
            { value: "upcoming", label: t.upcoming },
            { value: "past", label: t.past },
          ]}
        />

        {isMember && (
          // Opret begivenhed's own page, with this group ticked (as Opret gruppe is a page).
          <Link
            href={`/begivenheder/opret?gruppe=${group.id}`}
            className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} hover:bg-primary-solid-hover rounded-lg transition-colors`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            {t.create}
          </Link>
        )}
      </div>

      {/* Kommende / Tidligere: only the list waits for the other half. */}
      <LoadGate ready={!isLoading}>
        {() => (
          <>
      {events.length > 0 && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            {events.map((event) => (
              // The server lists a series by its next date only (OSO-1283).
              <EventCard key={event.id} event={event} moreDates={!showPast} headingLevel={3} />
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

      {events.length === 0 && (
        <div className="text-center py-12">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="mx-auto text-subtle-foreground mb-4">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
          <h2 className="text-lg font-semibold text-foreground mb-1">
            {showPast ? t.noPastEvents : t.noUpcomingEvents}
          </h2>
          <p className="text-sm text-muted-foreground">
            {showPast
              ? t.noPastEventsBody
              : t.firstEventBody}
          </p>
        </div>
      )}
          </>
        )}
      </LoadGate>
    </div>
  );
}
