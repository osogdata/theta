"use client";

import Link from "next/link";
import { Avatar } from "./ui/Avatar";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import { attendeeCountLabel, interestedCountLabel } from "@/lib/counts";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import { eventWhen } from "@/lib/dates";
import m from "@/lib/i18n/messages/cEvents";
import { RetryImg } from "@/components/ui/RetryImg";
import { HYPHENATE_CLASS, softHyphenate } from "@/lib/softHyphenate";
import { EventInviteOnlyBadge } from "./EventInviteOnlyBadge";

/**
 * How many of the server's `goingAvatars` the card shows.
 *
 * The wire sends twelve (`GOING_AVATAR_LIMIT`), and twelve `w-8` bubbles at a
 * 6px overlap are ~318px of unshrinkable flex item — wider than the whole
 * content box of a card on a phone, so the row spilled out of the card and
 * took the attendee count with it (OSO-392). Five fits the narrowest layout,
 * and nothing is lost by stopping there: the exact number is written out in
 * words right beside them.
 */
const MAX_GOING_AVATARS = 5;

/**
 * A series shown by its next date says how many follow (OSO-1283): on a
 * group's tab `moreDates` asks for it (`series.laterCount`); elsewhere the
 * server says so itself, in `series.laterOnList`, set only where the list
 * folded the series to that date (Begivenheder, OSO-2357).
 * `headingLevel`: h2 straight under a page's h1 (/begivenheder); h3 under a
 * group tab's own h2 (WCAG 1.3.1).
 */
export function EventCard({
  event,
  moreDates = false,
  approximate = false,
  headingLevel = 2,
}: {
  event: ThetaEvent;
  moreDates?: boolean;
  /** Distances from a town, an area or the profile's area: "ca." (OSO-2357). */
  approximate?: boolean;
  headingLevel?: 2 | 3;
}) {
  const locale = useLocale();
  const later = (moreDates ? event.series?.laterCount : event.series?.laterOnList) ?? 0;
  const t = useT(m);
  const start = new Date(event.startsAt);
  const month = t.monthShort(start.getMonth());
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const day = start.getDate();

  // A cover that fails twice (RetryImg) is the same colour as no cover.
  const noCover = <div className="w-full h-full bg-violet-400" />;
  return (
    <Link
      href={`/begivenheder/${event.id}`}
      className="block bg-surface rounded-card border border-border overflow-hidden hover:shadow-md transition-shadow"
    >
      <div className="relative h-40 sm:h-48 overflow-hidden">
        {event.coverUrl ? (
          <RetryImg src={event.coverUrl} alt="" className="w-full h-full object-cover" fallback={noCover} />
        ) : (
          noCover
        )}
        <div className="absolute top-3 left-3 bg-surface rounded-lg shadow-lg px-2.5 py-1.5 text-center min-w-[48px]">
          <div className="text-[0.625rem] font-bold text-destructive uppercase leading-tight">
            {month}
          </div>
          <div className="text-lg font-bold text-foreground leading-tight">
            {day}
          </div>
        </div>
        {/* Public badge. `isPubliclyVisible`, not `!isPrivate` — see the same
            badge on the event page for why the flag is only half the rule. */}
        {/* With "Efter invitation" (2026-10-30) under it when both apply. */}
        {(event.isPubliclyVisible || event.inviteOnly) && (
          <div className="absolute top-3 right-3 flex flex-col items-end gap-1">
            {event.isPubliclyVisible && (
              <div className="border border-success-foreground bg-success text-success-foreground text-[0.625rem] font-bold uppercase px-2 py-0.5 rounded-full shadow">
                {t.public}
              </div>
            )}
            {event.inviteOnly && <EventInviteOnlyBadge className="text-[0.625rem] shadow" />}
          </div>
        )}
      </div>

      <div className="p-4">
        <p className="text-xs font-medium text-primary uppercase">
          {eventWhen(event.startsAt, event.endsAt, locale)}
        </p>
        {later > 0 && <p className="text-xs text-muted-foreground mt-0.5">{t.moreDates(later)}</p>}

        <Heading aria-label={event.title} className={`font-bold text-foreground mt-1 text-lg leading-tight ${HYPHENATE_CLASS}`}>
          {softHyphenate(event.title)}
        </Heading>

        {(event.location || event.distanceKm != null) && (
          <p className="text-sm text-muted-foreground mt-1 flex items-center gap-1">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
              <circle cx="12" cy="10" r="3" />
            </svg>
            <span>
              <EventDistance event={event} approximate={approximate} />
            </span>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-3">
          {event.goingAvatars.length > 0 && (
            <div className="flex -space-x-1.5 shrink-0">
              {/* Keyed by ID. `username` is gone from the wire (O-21) and was
                  the key here. */}
              {event.goingAvatars.slice(0, MAX_GOING_AVATARS).map((a) => (
                <div key={a.id} className="border-2 border-surface rounded-full">
                  <Avatar url={a.avatar.medium} name={a.name ?? ""} size="sm" />
                </div>
              ))}
            </div>
          )}
          {/* Under the faces only once its column would be under 6rem (a
              larger text size, OSO-1243); otherwise beside them, as before. */}
          <p className="grow basis-24 min-w-0 text-xs text-muted-foreground">
            {event.rsvpSummary.goingCount > 0 && attendeeCountLabel(event.rsvpSummary.goingCount, locale)}
            {event.rsvpSummary.goingCount > 0 && event.rsvpSummary.interestedCount > 0 && " \u00b7 "}
            {event.rsvpSummary.interestedCount > 0 && interestedCountLabel(event.rsvpSummary.interestedCount, locale)}
            {event.rsvpSummary.goingCount === 0 && event.rsvpSummary.interestedCount === 0 && t.noSignUpsYet}
            {/* The discussion's posts, not their comments — as "Diskussion (N)". */}
            {event.postCount > 0 && (
              <>
                {" \u00b7 "}
                {t.posts(event.postCount)}
              </>
            )}
          </p>
        </div>

        {event.groups.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-3">
            {event.groups.map((g) => (
              <span
                key={g.id}
                className="inline-flex items-center px-2 py-0.5 text-xs font-medium bg-muted text-muted-foreground rounded-full"
              >
                {g.name}
              </span>
            ))}
          </div>
        )}
      </div>
    </Link>
  );
}

/**
 * Where an event is, and, from a place search on Begivenheder (OSO-2357), how
 * far: "Musikhuset, 3,2 km". An event placed by its host group's pin is
 * measured to the group, not the event, so it says "ca." (as does a distance
 * from a town, an area or the profile's area: `approximate`), and with no place
 * text of its own it names the group whose pin it is: "Strikkeklubben, ca. 1,8 km".
 */
export function EventDistance({ event, approximate = false }: { event: ThetaEvent; approximate?: boolean }) {
  const locale = useLocale();
  const t = useT(m);
  const byGroup = event.mapPoint?.source === "group";
  const km =
    event.distanceKm == null
      ? null
      : new Intl.NumberFormat(INTL_TAG[locale], { style: "unit", unit: "kilometer", maximumFractionDigits: 1 }).format(event.distanceKm);
  // The group whose pin placed it (`mapPoint.groupName`), not necessarily the first host.
  const where = event.location || (km && byGroup ? (event.mapPoint?.groupName ?? null) : null);
  return <>{[where, km && (byGroup || approximate ? t.aboutDistance(km) : km)].filter(Boolean).join(", ")}</>;
}
