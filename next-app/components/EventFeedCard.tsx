"use client";

import Link from "next/link";
import type { components, PostCard as V1PostCard } from "@theta/api-client";
import { Avatar } from "./ui/Avatar";
import { ProfileHoverCard } from "./ProfileHoverCard";
import { NameBadge } from "./NameBadge";
import { TimeAgo } from "./TimeAgo";
import { eventWhen } from "@/lib/dates";
import { EventRsvpButton } from "./EventRsvpButton";
import { GroupTab } from "./GroupTab";
import { EventInviteOnlyBadge } from "./EventInviteOnlyBadge";
import { EventSeriesLine } from "./EventSeries";
import { attendeeCountLabel, interestedCountLabel } from "@/lib/counts";
import { profileHref } from "@/lib/profileHref";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cEvents";
import { RetryImg } from "@/components/ui/RetryImg";
import { HYPHENATE_CLASS, softHyphenate } from "@/lib/softHyphenate";

type FeedEvent = components["schemas"]["FeedEvent"];

/**
 * A NEW EVENT'S CARD IN THE FEEDS (OSO-1209) — a doorway, not a post.
 *
 * The server writes one post per group the event is shared in and hands it
 * here with `post.event`; `PostCard` routes it to this card. Who created it,
 * the event (cover, date, title, place), and the answer. The event block is
 * a link to the event, where its discussion is: the card has no comments or
 * reactions of its own (`post.can` is all false). It says its group as a
 * post does (`showGroup`): the tab across its top.
 *
 * THE ANSWER is the event page's own button (`EventRsvpButton`, OSO-1236):
 * "Tilmeld" and the Deltager / Interesseret / Kan ikke menu, its errors and
 * its capacity rule. Its mutation (`useV1Rsvp`) writes the answer into EVERY
 * cached card of this event (`applyRsvpToCards`) — the home feed's, each
 * group's, the post page's — so the card renders `event` as given and holds
 * no copy of its own.
 *
 * The button goes once the event has started (Niels, 2026-10-27), and is
 * never drawn for a viewer who may not answer (`can.rsvp`).
 */
export function EventFeedCard({
  post,
  event,
  showGroup = false,
  groupTabStepsBack = false,
  menu,
  compact = false,
  preheader,
}: {
  /** The event's card post; or, for an event link pasted in a chat (OSO-1612), who made the event and when. */
  post: Pick<V1PostCard, "author" | "createdAt"> & { group?: V1PostCard["group"] };
  event: FeedEvent;
  showGroup?: boolean;
  /** On the post's own page: the tab steps back to the group (`GroupTab`). */
  groupTabStepsBack?: boolean;
  /** At the end of the top line: a chat card's ⋮ (OSO-1612). */
  menu?: React.ReactNode;
  /** In a chat (OSO-1612): the card's own frame is the only frame, so the event is a flat row with a thumb under one small line, at the chat card's padding, and the answer is given on the event's page. */
  compact?: boolean;
  /** With `compact`, in a group's own chat: the small line on top says what the card is, not who made the event. */
  preheader?: string;
}) {
  const t = useT(m);
  const locale = useLocale();
  const summary = event.rsvpSummary;
  const started = new Date(event.startsAt) <= new Date();
  const author = post.author;
  const authorHref = profileHref(author?.id ?? null);
  const authorName = author?.name ?? "";

  const counts = [
    summary.goingCount > 0 ? attendeeCountLabel(summary.goingCount, locale) : null,
    summary.interestedCount > 0 ? interestedCountLabel(summary.interestedCount, locale) : null,
  ].filter(Boolean);

  // A cover that fails twice (RetryImg) is the same colour as no cover.
  const noCover = <div aria-hidden className={`${compact ? "size-16 rounded-lg" : "w-24 sm:w-32"} shrink-0 bg-violet-400`} />;
  return (
    <article aria-label={event.title} className={`bg-surface rounded-card border border-border${showGroup ? " max-sm:border-feed-edge" : ""}`}>
      {showGroup && post.group && <GroupTab group={post.group} stepsBack={groupTabStepsBack} />}

      <div className={compact ? "p-3" : "px-gutter pt-4 pb-4"}>
        {compact ? (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-xs text-subtle-foreground">
              {preheader ?? `${authorName} ${event.series ? t.createdSeries : t.createdEvent}`}
              {" · "}
              <TimeAgo date={post.createdAt} />
            </p>
            {menu}
          </div>
        ) : (
          <div className="flex items-center gap-2.5 text-sm">
            {/* As a post's header: the hover card on the avatar and the name, the blue check beside it. */}
            <ProfileHoverCard userId={author?.id ?? null} categoryId={post.group?.id}>
              {authorHref ? (
                <Link href={authorHref} className="shrink-0" tabIndex={-1} aria-hidden>
                  <Avatar url={author?.avatar.medium ?? null} name={authorName} size="sm" />
                </Link>
              ) : (
                <span className="shrink-0">
                  <Avatar url={author?.avatar.medium ?? null} name={authorName} size="sm" />
                </span>
              )}
            </ProfileHoverCard>
            <p className="min-w-0 flex-1 text-muted-foreground">
              <ProfileHoverCard userId={author?.id ?? null} categoryId={post.group?.id} className="inline-flex items-center gap-1 align-middle">
                {authorHref ? (
                  <Link href={authorHref} className="font-semibold text-foreground hover:underline">
                    {authorName}
                  </Link>
                ) : (
                  <span className="font-semibold text-foreground">{authorName}</span>
                )}
              </ProfileHoverCard>
              <NameBadge nameVerified={author?.nameVerified} className="ml-1 align-middle" />{" "}
              {event.series ? t.createdSeries : t.createdEvent}
              {" · "}
              <TimeAgo date={post.createdAt} />
            </p>
            {menu}
          </div>
        )}

        <Link
          href={`/begivenheder/${event.id}`}
          className={compact ? "group mt-2 flex items-center gap-3" : "mt-3 flex overflow-hidden rounded-lg border border-border hover:shadow-md transition-shadow"}
        >
          {event.coverUrl ? (
            <RetryImg
              src={event.coverUrl}
              alt=""
              className={compact ? "size-16 shrink-0 rounded-lg object-cover" : "w-24 sm:w-32 shrink-0 object-cover"}
              fallback={noCover}
            />
          ) : (
            noCover
          )}
          <div className={compact ? "min-w-0 group-hover:[&_h3]:underline" : "min-w-0 p-3"}>
            <p className="text-xs font-medium text-primary uppercase">
              {eventWhen(event.startsAt, event.endsAt, locale)}
            </p>
            <h3 className={`mt-1 font-bold text-foreground leading-tight ${HYPHENATE_CLASS}`} aria-label={event.title}>
              {softHyphenate(event.title)}
            </h3>
            {event.location && <p className="mt-1 text-sm text-muted-foreground truncate">{event.location}</p>}
            {/* OSO-1283: a series has this one card, its first date's. */}
            {event.series && <EventSeriesLine series={event.series} className="mt-1 block text-sm text-muted-foreground" />}
            {event.inviteOnly && <EventInviteOnlyBadge className="mt-1.5" />}
            {counts.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{counts.join(" · ")}</p>}
          </div>
        </Link>

        {!compact && event.can.rsvp && !started && (
          <div className="mt-3">
            <EventRsvpButton eventId={event.id} currentStatus={event.myRsvp} canRsvpGoing={event.can.rsvpGoing} inlineError />
          </div>
        )}
      </div>
    </article>
  );
}
