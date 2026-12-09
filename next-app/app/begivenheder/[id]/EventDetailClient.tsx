"use client";

import { use, useState } from "react";
import Link from "next/link";
import { BackLink } from "@/components/BackLink";
import { EventDetailLoading, EventDetailStandIn, stepsBackToEvents } from "@/components/EventDetailLoading";
import { useLoadGate } from "@/components/ui/Loading";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { isThetaError } from "@theta/api-client";
import {
  useDeleteEvent,
  useV1Event,
  useV1EventRsvps,
  useV1EventHostGroups,
  type RsvpStatus,
} from "@/lib/hooks/useEvents";
import { loginHref } from "@/lib/loginHref";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useMarkOpenedRead } from "@/lib/hooks/useNotifications";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { Avatar } from "@/components/ui/Avatar";
import { ProfileHoverCard } from "@/components/ProfileHoverCard";
import { NameBadge } from "@/components/NameBadge";
import { EventRsvpButton } from "@/components/EventRsvpButton";
import { attendeeCountLabel, interestedCountLabel } from "@/lib/counts";
import { EventComposer } from "@/components/EventComposer";
import { EventOrganizers } from "@/components/EventOrganizers";
import { EventOrganizerGroups } from "@/components/EventOrganizerGroups";
import { EventActionsMenu } from "@/components/EventActionsMenu";
import { EventDiscussion } from "@/components/EventDiscussion";
import { EventFaq } from "@/components/EventFaq";
import { RichContent } from "@/components/RichContent";
import { cn } from "@/components/ui/cn";
import { Card } from "@/components/ui/Card";
import { ASIDE_COLUMN } from "@/components/pageColumns";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EventSeriesLine, SeriesScopeDialog } from "@/components/EventSeries";
import { Checkbox } from "@/components/ui/Checkbox";
import { MENTION_PILL } from "@/lib/mentionPill";
import { cookedToPlainText } from "@/lib/processCooked";
import { ShareButton } from "@/components/ShareButton";
import { formatFullDate, formatTime } from "@/lib/dates";
import { AddToCalendarButton } from "@/components/AddToCalendarButton";
import { SignInToSee } from "@/components/SignInToSee";
import { EventMembersOnly, JoinGroupsDialog } from "@/components/EventMembersOnly";
import { postNative, useNativeCap } from "@/lib/nativeBridge";
import { formatCount } from "@/lib/counts";
import { HYPHENATE_CLASS, softHyphenate } from "@/lib/softHyphenate";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";
import composerMessages from "@/lib/i18n/messages/cEvents";
import { EditButton } from "@/components/EditButton";
import { BUTTON_EDGE, UNCHOSEN_TAB } from "@/components/ui/forcedColors";
import { EventSignupBanner } from "@/components/EventSignupBanner";
import { EventSignupForm, GuestSignupForm } from "@/components/EventSignupForm";
import { EventAttendanceRequest } from "@/components/EventAttendanceRequest";
import { EventInviteOnlyBadge } from "@/components/EventInviteOnlyBadge";
import { EventAttendanceRequests, RemoveAttendeeButton } from "@/components/EventAttendanceRequests";
import { EventRemovedList, RemoveFromEventButton } from "@/components/EventRemovals";
import attendanceAdminMessages from "@/lib/i18n/messages/eventAttendanceAdmin";
import grouplessMessages from "@/lib/i18n/messages/grouplessEvents";
import attendanceMessages from "@/lib/i18n/messages/eventAttendance";
import signupMessages from "@/lib/i18n/messages/eventSignup";
import { Button } from "@/components/ui/Button";
import { eventSharePath, eventSignupPagePath } from "@/lib/standalonePages";
import { locationHref } from "@/lib/locationHref";
import { EventMap } from "@/components/EventMap";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import verificationGate from "@/lib/i18n/messages/verificationGate";

/**
 * THE EVENT PAGE, ON /api/v1 — spec §2.8
 *
 * THE WHOLE SCREEN, AND ALL OF ITS FETCHING. `page.tsx` is a server shell that
 * exists only to hold `generateMetadata` — nothing is server-rendered or
 * hydrated from it. It also carries the route's `<title>` now, which is why
 * this file no longer calls `useTitle`: that hook re-applies a title only over
 * the layout's generic fallback, so on a route with real metadata the call was
 * dead.
 *
 * THREE REQUESTS BECAME TWO. The page used to read the event, then read the
 * FIRST HOSTING GROUP by slug purely to answer "am I a member, so may I
 * RSVP" — a second document fetched for one boolean. `event.can.rsvp` is that
 * boolean, from the predicate `PUT /events/{id}/rsvp` enforces, so the group
 * read is gone entirely (D8/D11).
 *
 * `is_creator` is gone too: `can.edit` and `can.delete` are the routes' own
 * verdicts, which is what makes a GROUP ADMIN able to tidy up an event they
 * did not create — something `is_creator` said no to and the server said yes.
 *
 * THE OPTIMISTIC RSVP STATE IS GONE. `PUT /events/{id}/rsvp` answers the
 * COMPLETE, authoritative summary and the hook splices it into the cached
 * event, so there is no local mirror to reconcile — which matters now that
 * capacity is enforced (`409 eventAtCapacity`) and a refused `going` used to
 * leave the optimistic count standing.
 */

export default function EventDetailClient({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const locale = useLocale();
  const t = useT(m);
  const { id } = use(params);
  const eventId = parseInt(id, 10);
  const { data: event, isLoading, error } = useV1Event(eventId);
  const gate = useLoadGate(!isLoading, { once: true });
  // Opening the event reads its notifications (OSO-1051).
  useMarkOpenedRead(event ? { eventId: event.id } : null);
  const { data: currentUser } = useCurrentUser();
  const [activeTab, setActiveTab] = useState<RsvpStatus>("going");
  // The editors' "Anmodninger" tab on an invite-only event, beside the two
  // above; `?fane=anmodninger` opens on it (the request notifications link there).
  const fane = useSearchParams().get("fane");
  // Or the organisers' "Fjernet" on an event with no group (OSO-1643).
  const [otherTab, setOtherTab] = useState<"requests" | "removed" | null>(fane === "anmodninger" ? "requests" : null);
  const showRequests = otherTab === "requests" && (event?.can.manageAttendance ?? false);
  const showRemoved = otherTab === "removed" && (event?.can.removeAttendees ?? false);
  const otherShown = showRequests || showRemoved;
  const tGroupless = useT(grouplessMessages);
  // Which part of the event is being edited in place, if any (one at a time).
  // `?rediger=info|details|groups` opens on that part: the app's own event
  // screen sends its edit buttons here, and when the part is saved or left
  // the app's screen closes again (`close`) — a browser just stays.
  const asked = useSearchParams().get("rediger");
  const [editingPart, setEditing] = useState<"info" | "details" | "groups" | null>(
    asked === "info" || asked === "details" || asked === "groups" ? asked : null,
  );
  // The groups are the organizers' (OSO-1228). An older app build still sends
  // a co-editor to `?rediger=groups`: that is nothing being edited, so the
  // parts they may edit keep their buttons.
  const editing = editingPart === "groups" && !event?.can.manageEditors ? null : editingPart;
  const stopEditing = () => {
    setEditing(null);
    if (asked) postNative("close", { type: "close" });
  };
  const tce = useT(composerMessages);
  const ts = useT(signupMessages);
  const ta = useT(attendanceMessages);
  const tad = useT(attendanceAdminMessages);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const isLoggedIn = !!currentUser;
  const canRsvp = event?.can.rsvp ?? false;
  /**
   * In the app the discussion is a native screen of its own (native-feed spec,
   * "Event discussion"), so the page shows one row that links there — and does
   * not mount, or fetch, the inline one.
   */
  const discussionElsewhere = useNativeCap("event-discussion");

  /**
   * WHO IS GOING IS SIGNED-IN ONLY (OSO-695), and this page is where a
   * genuinely signed-out reader lands — `/begivenheder` is a public path. So
   * the sheet is not even asked for until `/me` says there is a session: the
   * 401 the ask would get is already known, and re-asking it per tab switch
   * bought nothing. The render below draws "Log ind for at se …" from the
   * same fact, plus the 401 itself for the session that lapses mid-visit.
   */
  const signedIn = useSignedIn();
  const { readOnly } = useVerificationGate();
  const tg = useT(verificationGate);
  /**
   * And only where the sheet is theirs to read (OSO-785): a PUBLIC event
   * opened by its link shows a stranger the counts, not the people — the
   * server answers 404 there, and `can.readDiscussion` says so up front.
   */
  const canSeeInside = event?.can.readDiscussion ?? false;
  /**
   * INVITE-ONLY: who is coming is for the editors and for the people going or
   * interested (spec 2026-10-30). Anybody else — a requester, a declined one,
   * a listed person who has not answered — gets the counts, so the sheet is
   * not asked for; and a refusal that comes anyway (`attendeesRefused`) is
   * drawn the same way, never as an error.
   */
  const attendeesHidden =
    (event?.inviteOnly ?? false) &&
    !(event?.can.manageAttendance ?? false) &&
    event?.myRsvp !== "going" &&
    event?.myRsvp !== "interested";
  const rsvpsQuery = useV1EventRsvps(eventId, activeTab, {
    enabled: signedIn === true && canSeeInside && !attendeesHidden,
  });
  const attendeesRefused =
    attendeesHidden ||
    isThetaError(rsvpsQuery.error, "forbidden") ||
    isThetaError(rsvpsQuery.error, "notFound");
  /** "Bliv også medlem af …", ticked until the visitor says otherwise (OSO-785). */
  const [joinSignupGroup, setJoinSignupGroup] = useState(true);
  /** The anonymous form was answered "closed" (OSO-785): it stays said, in its place. */
  const [signupClosed, setSignupClosed] = useState(false);
  const rsvpsSignedOut =
    signedIn === false || isThetaError(rsvpsQuery.error, "unauthenticated");
  const attendees = rsvpsQuery.data?.pages.flatMap((page) => page.items) ?? [];

  const deleteMutation = useDeleteEvent();

  const rsvpCounts = event?.rsvpSummary ?? {
    goingCount: 0,
    interestedCount: 0,
    notGoingCount: 0,
  };
  const currentRsvp = event?.myRsvp ?? null;
  /**
   * The box only for somebody joining nothing yet (`offerJoin`: in none of the
   * event's groups, no row in this one) who has not answered yet — changing
   * an answer (going ⇄ interested) sends no join.
   */
  const offerSignupGroup =
    isLoggedIn &&
    canRsvp &&
    (event?.signupGroup?.offerJoin ?? false) &&
    currentRsvp !== "going" &&
    currentRsvp !== "interested";

  /* The back link, dimmed until it works, and the loader where the event
     will be. */
  if (!gate.show) return <EventDetailLoading />;

  /**
   * A 404 IS THE ANSWER. A soft-deleted event, an event that never existed and
   * an event this viewer may not see are one answer by design (E7/D7), so the
   * page says the one thing all three are allowed to say.
   */
  if (!event || isThetaError(error, "notFound")) {
    return <EventNotVisible eventId={eventId} notFound={t.notFound} />;
  }

  /**
   * Full (OSO-785): no anonymous form, which could only say so after the mail.
   * From the counts — `can.rsvpGoing` is a signed-in viewer's own answer.
   */
  const full = event.capacity != null && rsvpCounts.goingCount >= event.capacity;
  /** Open sign-up, signed out: the form takes the place of "Log ind for at tilmelde dig". */
  /**
   * OSO-1577: signed in but read-only until verified. Where anybody may sign
   * up, they do so as a guest, exactly as a visitor without an account can.
   * `isPubliclyVisible`, because the guest route answers 404 for an event a
   * visitor could not see. Not once they have answered or asked: that is
   * theirs to see and take back. Nor once the organisers removed them (OSO-1643).
   */
  const guest =
    readOnly &&
    event.openSignup &&
    event.isPubliclyVisible &&
    currentRsvp == null &&
    !event.myAttendanceRequest &&
    !event.viewerRemoved;
  const anonymousSignup = (!isLoggedIn || guest) && event.openSignup;
  const SignupForm = guest ? GuestSignupForm : EventSignupForm;

  /* Delete — `can`, from the route's own predicate (D11), so a group admin can
     tidy up an event they did not create. With the card's other edits. */
  /* Asked in a dialog, not by turning the button red in place: a double
     click on "Slet" used to confirm it, and there was no way back. */
  const deleteButton = (
    <>
      <button
        onClick={() => setConfirmDelete(true)}
        className="px-3 py-1.5 text-sm font-medium text-destructive bg-red-50 dark:bg-red-950 rounded-lg hover:bg-red-100 dark:hover:bg-red-900 transition-colors"
      >
        {t.delete}
      </button>
      {event.series ? (
        // OSO-1283: a date of a series asks whether the later dates go too.
        <SeriesScopeDialog
          open={confirmDelete}
          title={tce.seriesDeleteTitle}
          destructive
          onChoose={(scope) =>
            deleteMutation.mutate(
              { id: eventId, scope },
              { onSuccess: () => router.push("/begivenheder"), onSettled: () => setConfirmDelete(false) },
            )
          }
          onCancel={() => setConfirmDelete(false)}
        />
      ) : (
      <ConfirmDialog
        open={confirmDelete}
        title={t.deleteTitle}
        confirmLabel={t.delete}
        pending={deleteMutation.isPending}
        pendingLabel={t.deleting}
        onConfirm={() =>
          deleteMutation.mutate(eventId, {
            onSuccess: () => router.push("/begivenheder"),
            onSettled: () => setConfirmDelete(false),
          })
        }
        onCancel={() => setConfirmDelete(false)}
      />
      )}
    </>
  );

  /* OSO-394 / OSO-461. Share and add-to-calendar, for EVERYONE, signed in
     or not: a stranger who was sent the link is the likeliest person to pass
     it on, and neither needs a session. Just their icons, named for a screen
     reader and in a tooltip. With open sign-up it shares the sign-up page
     (OSO-1082), what a stranger was sent the link for, until the event is over. */
  const shareAndCalendar = (
    <>
      <ShareButton
        iconOnly
        label={t.share}
        title={event.title}
        path={eventSharePath(event)}
      />
      <AddToCalendarButton
        iconOnly
        event={{
          id: event.id,
          title: event.title,
          // `description` is the composer's markdown now (`**`, `<ins>`,
          // `@[id]`) — a calendar wants the words, not the syntax.
          description: event.descriptionHtml
            ? cookedToPlainText(event.descriptionHtml)
            : event.description,
          location: event.location,
          startsAt: event.startsAt,
          endsAt: event.endsAt,
        }}
      />
    </>
  );

  return (
    <div className={cn("flex gap-4", gate.fade && "animate-arrive")}>
    <div className="flex-1 min-w-0 space-y-4">
      <EventSignupBanner />
      {!event.can.rsvp && joinOpen && (
        <JoinGroupsDialog eventId={event.id} groups={event.groups} open={joinOpen} onClose={() => setJoinOpen(false)} />
      )}
      <BackLink
        href="/begivenheder"
        // A group's own Begivenheder tab is "Begivenheder" too: back to it.
        stepsBackFrom={stepsBackToEvents}
      >
        {t.back}
      </BackLink>

      <Card>
        {/* 2:1, as on the sign-up page, so a cover made for one fits the other. */}
        <div className="aspect-[2/1] overflow-hidden relative rounded-t-card">
          {event.coverUrl ? (
            <img
              src={event.coverUrl}
              alt=""
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full bg-violet-400" />
          )}
          {/* "Skift cover" on the picture, as on a group's page. */}
          {event.can.edit && <EventComposer open section="cover" editEvent={event} onClose={() => {}} />}
        </div>

        <div className="p-4 sm:p-6">
          {editing === "info" ? (
            <>
              <EventComposer open section="info" editEvent={event} onClose={stopEditing} />
              {event.can.delete && (
                <div className="mt-4 pt-4 border-t border-border">{deleteButton}</div>
              )}
            </>
          ) : (
          <>
          <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-sm font-medium text-primary">
              {formatFullDate(event.startsAt, locale)}
            </p>
            {/* `isPubliclyVisible`, NOT `!isPrivate`. The flag is half the
                rule: an event that is not private but is hosted only in a
                private group is invisible to a stranger, and the badge used to
                say "Offentlig" directly above a share button that says the
                opposite. */}
            {event.isPubliclyVisible && (
              <span className="inline-flex items-center px-2 py-0.5 text-xs font-bold uppercase bg-success-muted text-success-muted-foreground rounded-full forced-colors:border forced-colors:border-[CanvasText]">
                {t.public}
              </span>
            )}
            {event.inviteOnly && <EventInviteOnlyBadge />}
          </div>

          {/* A long word breaks with a hyphen instead of running out of the card;
              the name read out is the title as written. */}
          <h1 aria-label={event.title} className={`mt-1 text-2xl sm:text-3xl font-bold text-foreground ${HYPHENATE_CLASS}`}>
            {softHyphenate(event.title)}
          </h1>
          </div>
          {/* Share and calendar beside the edit button on a computer; on a
              phone they sit under the RSVP button instead. The edit button,
              when there is one, is always the last. */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden sm:flex items-center gap-2">{shareAndCalendar}</div>
            <EventActionsMenu event={event} />
            {/* Edits the card's own lines in place, as the profile's button does. */}
            {event.can.edit && editing === null && (
              <EditButton label={t.editEvent} onClick={() => setEditing("info")} />
            )}
          </div>
          </div>

          <div className="flex items-center gap-2 mt-3 text-sm text-muted-foreground">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
            <span>
              {formatTime(event.startsAt, locale)}
              {event.endsAt && ` - ${formatTime(event.endsAt, locale)}`}
            </span>
          </div>

          {event.series && (
            <div className="flex items-center gap-2 mt-2 text-sm text-muted-foreground">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="17 1 21 5 17 9" />
                <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                <polyline points="7 23 3 19 7 15" />
                <path d="M21 13v2a4 4 0 0 1-4 4H3" />
              </svg>
              <EventSeriesLine series={event.series} />
            </div>
          )}

          {event.location && (
            <div className="flex items-center gap-2 mt-2 text-sm text-muted-foreground">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
              {locationHref(event.locationUrl) ? (
                <a
                  href={locationHref(event.locationUrl)!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  {event.location}
                </a>
              ) : (
                <span>{event.location}</span>
              )}
            </div>
          )}

          {event.point && event.address && <p className="mt-1 pl-6 text-sm text-muted-foreground">{event.address}</p>}

          {event.capacity && (
            <div className="flex items-center gap-2 mt-2 text-sm text-muted-foreground">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              <span>
                {t.seats(rsvpCounts.goingCount, event.capacity)}
              </span>
            </div>
          )}

          {event.point && <EventMap point={event.point} address={event.address ?? null} />}

          {/* Arrangeret af: the organizing group, or the creator and the
              co-editors (OSO-1228). */}
          <EventOrganizers event={event} />

          {/* RSVP + counts row. WRAPS: the join button's label is a sentence
              ("Bliv medlem for at tilmelde dig") and the two counts grow with
              the event, so on a phone the three of them are wider than the
              card and used to spill straight out of it (OSO-392). */}
          <div className="mt-5 pt-4 border-t border-border space-y-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            {anonymousSignup && full && <p className="text-sm font-medium text-foreground">{ts.full}</p>}
            {/* With the form, its own "Log ind" stands in; a full event has no form. */}
            {anonymousSignup && !full ? null : !isLoggedIn ? (
              <Link
                href={loginHref(pathname)}
                className={`flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground hover:bg-primary-solid-hover transition-colors`}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  <polyline points="10 17 15 12 10 7" />
                  <line x1="15" y1="12" x2="3" y2="12" />
                </svg>
                {t.signInToRsvp}
              </Link>
            ) : event.viewerRemoved ? (
              // The organisers took them off an event with no group (OSO-1643).
              <p className="text-sm text-muted-foreground">{tGroupless.youWereRemoved}</p>
            ) : event.myAttendanceRequest || event.can.requestAttendance ? (
              // Invite-only and not on the list (spec 2026-10-30): a request,
              // or where it stands.
              <EventAttendanceRequest
                eventId={event.id}
                request={event.myAttendanceRequest}
                canRequest={event.can.requestAttendance}
                question={event.requestQuestion}
              />
            ) : canRsvp ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <EventRsvpButton
                  eventId={event.id}
                  currentStatus={currentRsvp}
                  canRsvpGoing={event.can.rsvpGoing}
                  joinGroup={offerSignupGroup && joinSignupGroup}
                />
                {/* On the list and not answered yet: why the ordinary button is theirs. */}
                {event.inviteOnly && currentRsvp !== "going" && currentRsvp !== "interested" && (
                  <span className="text-sm text-muted-foreground">{ta.youAreInvited}</span>
                )}
              </div>
            ) : (
              // Not the first group: a dialog lists them all, and any one of them will do.
              <button
                type="button"
                onClick={() => setJoinOpen(true)}
                className="flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-primary-muted/40 text-primary-muted-foreground border border-violet-200 dark:border-violet-800 hover:bg-violet-100 dark:hover:bg-violet-950 transition-colors"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <line x1="19" y1="8" x2="19" y2="14" />
                  <line x1="22" y1="11" x2="16" y2="11" />
                </svg>
                {t.joinToRsvp}
              </button>
            )}
            {/* Beside the button; on a phone only the icons and numbers. */}
            <div className="text-sm text-muted-foreground">
              <div className="flex items-center gap-x-4">
                {/* Who is going, as on the event card. Empty where the viewer
                    may not see them (signed out, or a public event opened by
                    its link): then nothing stands here. Five on a phone. */}
                {event.goingAvatars.length > 0 && (
                  <div className="flex -space-x-1.5 shrink-0">
                    {event.goingAvatars.map((a, i) => (
                      // The profile card on hover (OSO-1278), as Facepile: it names them, so no title.
                      <ProfileHoverCard key={a.id} userId={a.id} className={cn(i >= 5 && "max-sm:hidden")}>
                        <Link
                          href={`/profil/${a.id}`}
                          aria-label={a.name ?? undefined}
                          className="border-2 border-surface rounded-full"
                        >
                          <Avatar url={a.avatar.medium} name={a.name ?? ""} size="sm" />
                        </Link>
                      </ProfileHoverCard>
                    ))}
                  </div>
                )}
                <RsvpCount
                  label={attendeeCountLabel(rsvpCounts.goingCount, locale)}
                  count={formatCount(rsvpCounts.goingCount, locale)}
                  icon={<polyline points="20 6 9 17 4 12" />}
                />
                {/* No "0 interesserede" (OSO-1292); the tab below still says it. */}
                {rsvpCounts.interestedCount > 0 && (
                  <RsvpCount
                    label={interestedCountLabel(rsvpCounts.interestedCount, locale)}
                    count={formatCount(rsvpCounts.interestedCount, locale)}
                    icon={<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />}
                  />
                )}
              </div>
            </div>
          </div>
            {/* Open sign-up's "become a member too" (OSO-785): only where there
                is a sign-up group and the visitor has no standing in it yet. */}
            {/* Not beside a guest's form (OSO-1577), which asks the same itself. */}
            {offerSignupGroup && event.signupGroup && !guest && (
              <Checkbox
                checked={joinSignupGroup}
                onChange={() => setJoinSignupGroup((v) => !v)}
                label={
                  event.signupGroup.joinsAsRequest
                    ? t.alsoAskToJoinGroup(event.signupGroup.name)
                    : t.alsoJoinGroup(event.signupGroup.name)
                }
              />
            )}
            {/* `signedIn`, not `isLoggedIn`: not drawn while `/me` is still out. */}
            {guest && !full && !signupClosed && <p className="text-sm text-muted-foreground">{tg.guestSignupHint}</p>}
            {(signedIn === false || guest) && signupClosed ? (
              // Closed under an open form: the re-read event takes the form
              // away, so say why — as a full event says it is full.
              <p role="status" className="text-sm font-medium text-foreground">{ts.closed}</p>
            ) : (
              anonymousSignup && !full && (signedIn === false || guest) && (
                <SignupForm
                  eventId={event.id}
                  signupGroup={event.signupGroup}
                  inviteOnly={event.inviteOnly}
                  onClosed={() => setSignupClosed(true)}
                />
              )
            )}
            {/* On a phone: under the RSVP button (on a computer, by the edit button). */}
            <div className="flex items-center gap-2 sm:hidden">{shareAndCalendar}</div>
          </div>

          {/* The sign-up page of its own (OSO-785), for the organizer to pass on. */}
          {event.can.edit && event.openSignup && (
            <div className="mt-4 rounded-lg bg-muted px-3 py-3">
              <h2 className="text-sm font-medium text-foreground">{ts.pageHeading}</h2>
              <p className="text-sm text-muted-foreground mt-0.5">{ts.pageHint}</p>
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <ShareButton label={ts.sharePage} title={event.title} path={eventSignupPagePath(event.id)} />
                <Button asChild size="sm" variant="ghost">
                  <Link href={eventSignupPagePath(event.id)}>{ts.openPage}</Link>
                </Button>
              </div>
            </div>
          )}

          {/* Allowed to delete but not to edit: no edit mode to find it in. */}
          {event.can.delete && !event.can.edit && <div className="mt-4">{deleteButton}</div>}
          </>
          )}
        </div>
      </Card>

      {(event.description || event.can.edit) && (
        <Card className="p-4 sm:p-6">
          <div className="flex items-center justify-between gap-3 mb-2 min-h-9">
            <h2 className="font-bold text-foreground">{t.details}</h2>
            {event.can.edit && editing === null && (
              <EditButton label={t.editDetails} onClick={() => setEditing("details")} />
            )}
          </div>
          {editing === "details" ? (
            <EventComposer open section="details" editEvent={event} onClose={stopEditing} />
          ) : !event.description ? (
            // An editor's empty description: what the field asks for, greyed.
            <p className="text-sm text-subtle-foreground">{tce.descriptionPlaceholder}</p>
          ) : event.descriptionHtml ? (
            <RichContent
              density="post"
              html={event.descriptionHtml}
              className={cn("prose text-sm text-foreground", MENTION_PILL)}
            />
          ) : (
            // Saved before descriptions were rendered: plain text is what they are.
            <p className="text-sm text-foreground whitespace-pre-wrap">
              {event.description}
            </p>
          )}
        </Card>
      )}

      {/* OSO-1227. Edited with the description, so it steps aside while that is open. */}
      {event.faq.length > 0 && editing !== "details" && (
        <Card className="p-4 sm:p-6">
          <EventFaq faq={event.faq} className="text-sm" />
        </Card>
      )}

      {/* An event with no group (OSO-1643) is in none: the card is for its
          organiser alone, to move it into one, for good. */}
      {(!event.groupless || event.can.manageEditors) && (
      <Card className="p-4 sm:p-6">
        <div className="flex items-center justify-between gap-3 mb-3 min-h-9">
          <h2 className="font-bold text-foreground">{t.groups}</h2>
          {/* Which groups hold the event is the organizers' call, not a
              co-editor's: the server takes `groupIds` only with
              `can.manageEditors` (OSO-1228). */}
          {event.can.manageEditors && editing === null && (
            event.groupless ? (
              <Button size="md" variant="outline" onClick={() => setEditing("groups")}>
                {tGroupless.moveToGroup}
              </Button>
            ) : (
              <EditButton label={t.editGroups} onClick={() => setEditing("groups")} />
            )
          )}
        </div>
        {editing === "groups" ? (
          <EventComposer open section="groups" editEvent={event} onClose={stopEditing} />
        ) : event.groupless ? (
          <p className="text-sm text-muted-foreground">{tGroupless.noGroup}</p>
        ) : (
        <div className="flex flex-wrap gap-2">
          {event.groups.map((g) => (
            <Link
              key={g.id}
              href={`/grupper/${g.slug}`}
              className="inline-flex items-center gap-2.5 px-3 py-1.5 text-sm font-medium bg-muted text-foreground rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors forced-colors:border forced-colors:border-[color:LinkText]"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              {g.name}
            </Link>
          ))}
        </div>
        )}
      </Card>
      )}

      <Card className="p-4 sm:p-6">
        <h2 className="font-bold text-foreground mb-3">{t.attendees}</h2>

        <div className="flex flex-wrap gap-1 mb-4 border-b border-border">
          <button
            onClick={() => {
              setActiveTab("going");
              setOtherTab(null);
            }}
            aria-pressed={!otherShown && activeTab === "going"}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              !otherShown && activeTab === "going"
                ? "border-primary text-primary"
                : `border-transparent ${UNCHOSEN_TAB} text-muted-foreground hover:text-foreground`
            }`}
          >
            {t.goingTab(rsvpCounts.goingCount)}
          </button>
          <button
            onClick={() => {
              setActiveTab("interested");
              setOtherTab(null);
            }}
            aria-pressed={!otherShown && activeTab === "interested"}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              !otherShown && activeTab === "interested"
                ? "border-primary text-primary"
                : `border-transparent ${UNCHOSEN_TAB} text-muted-foreground hover:text-foreground`
            }`}
          >
            {t.interestedTab(rsvpCounts.interestedCount)}
          </button>
          {event.can.manageAttendance && (
            <button
              onClick={() => setOtherTab("requests")}
              aria-pressed={showRequests}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                showRequests
                  ? "border-primary text-primary"
                  : `border-transparent ${UNCHOSEN_TAB} text-muted-foreground hover:text-foreground`
              }`}
            >
              {tad.requestsToJoinTab(event.pendingRequestCount ?? 0)}
            </button>
          )}
          {event.can.removeAttendees && (
            <button
              onClick={() => setOtherTab("removed")}
              aria-pressed={showRemoved}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                showRemoved
                  ? "border-primary text-primary"
                  : `border-transparent ${UNCHOSEN_TAB} text-muted-foreground hover:text-foreground`
              }`}
            >
              {tGroupless.removedTab}
            </button>
          )}
        </div>

        {/* Signed out, the sheet is signed-in only (OSO-695): who is going is
            a list of people, and people are login-only. The counts in the tabs
            stay — and the sentence follows the tab, like the empty state
            below it. */}
        {showRequests ? (
          <EventAttendanceRequests event={event} />
        ) : showRemoved ? (
          <EventRemovedList event={event} />
        ) : !canSeeInside ? (
          <p className="text-sm text-subtle-foreground py-4 text-center">
            {event.inviteOnly ? ta.attendeesForInvited : t.attendeesForParticipants}
          </p>
        ) : rsvpsSignedOut ? (
          <SignInToSee
            what={
              activeTab === "going" ? t.signInToSeeGoing : t.signInToSeeInterested
            }
          />
        ) : attendeesRefused ? (
          // Invite-only, and not theirs to read: the counts in the tabs stand.
          <p className="text-sm text-subtle-foreground py-4 text-center">{ta.attendeesForInvited}</p>
        ) : attendees.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {attendees.map((a) => (
              <div key={a.user.id} className="flex min-w-0 items-center">
                {/* The profile card on hover (OSO-1278), as MemberGrid: the
                    avatar is a mouse target only, the name is the link. */}
                <div className="flex min-w-0 flex-1 items-center gap-2.5 p-2">
                  <ProfileHoverCard userId={a.user.id}>
                    <Link href={`/profil/${a.user.id}`} tabIndex={-1} aria-hidden>
                      <Avatar url={a.user.avatar.medium} name={a.user.name ?? ""} size="sm" />
                    </Link>
                  </ProfileHoverCard>
                  <ProfileHoverCard userId={a.user.id} className="min-w-0">
                    <Link href={`/profil/${a.user.id}`} className="block text-sm font-medium text-foreground truncate hover:underline">
                      {a.user.name}
                    </Link>
                  </ProfileHoverCard>
                  <NameBadge nameVerified={a.user.nameVerified} className="-ml-1.5" />
                </div>
                {/* An organiser of an event with no group takes somebody off it
                    (OSO-1643); of an invite-only one, declines them. The author stays. */}
                {a.user.id !== currentUser?.id &&
                  (event.can.removeAttendees ? (
                    a.user.id !== event.createdBy?.id && <RemoveFromEventButton event={event} user={a.user} />
                  ) : (
                    event.can.manageAttendance && <RemoveAttendeeButton event={event} user={a.user} />
                  ))}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-subtle-foreground py-4 text-center">
            {activeTab === "going" ? t.noGoing : t.noInterested}
          </p>
        )}

        {!otherShown && rsvpsQuery.hasNextPage && (
          <button
            type="button"
            onClick={() => rsvpsQuery.fetchNextPage()}
            disabled={rsvpsQuery.isFetchingNextPage}
            className="w-full py-3 text-sm text-primary hover:underline disabled:opacity-50"
          >
            {rsvpsQuery.isFetchingNextPage ? t.loading : t.showMore}
          </button>
        )}
      </Card>

      {discussionElsewhere ? (
        <Link
          href={`/begivenheder/${event.id}/diskussion`}
          className="flex items-center justify-between bg-surface rounded-card border border-border p-4 sm:px-6 font-bold text-foreground hover:bg-surface-2 transition-colors"
        >
          <span>
            {t.discussion}{" "}
            <span className="font-normal text-muted-foreground">{t.discussionPosts(formatCount(event.postCount, locale))}</span>
          </span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-muted-foreground">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </Link>
      ) : (
        <EventDiscussion event={event} />
      )}
    </div>

    {/* The right-hand column every page has from `aside` (OSO-1008): the
        group that organizes the event, or the groups it is in. Who is going
        is the "Deltagere" card's. */}
    <div className={ASIDE_COLUMN}>
      <div className="sticky top-[4.5625rem]">
        <EventOrganizerGroups event={event} />
      </div>
    </div>
    </div>
  );
}

/**
 * A 404 IS STILL THE EVENT'S ANSWER (E7/D7): a deleted event, one that never
 * existed and one this viewer may not see answer alike, and none of the
 * event's details reach this page. What differs is the page: when the event
 * has a hosting group the viewer may be told about (`GET /events/{id}/
 * host-groups`), they get the event page's shape, blurred, under a modal that
 * says whose members it is for and how in — or the login card when signed out
 * (`EventMembersOnly`). Otherwise: "findes ikke".
 */
function EventNotVisible({ eventId, notFound }: { eventId: number; notFound: string }) {
  const signedIn = useSignedIn();
  const hosts = useV1EventHostGroups(eventId, true);
  const groups = hosts.data ?? [];
  if (hosts.isLoading || (groups.length > 0 && signedIn === undefined)) {
    return null; // not "findes ikke" before the group has had its say
  }
  if (groups.length === 0) {
    return (
      <Card className="p-8 text-center">
        <p className="text-muted-foreground">{notFound}</p>
      </Card>
    );
  }
  // The blurred page fills the room the page has and is cut there, so a modal
  // that fits on the screen leaves nothing to scroll; a taller one (a phone
  // turned sideways) still makes the page taller. `relative z-10` on the modal: the
  // blur's `filter` paints the page as its own layer, above a plain sibling.
  return (
    <div className="relative min-h-full">
      <div aria-hidden inert className="absolute inset-0 overflow-hidden blur-sm select-none forced-colors:hidden">
        <EventDetailStandIn />
      </div>
      <div className="relative z-10 mx-auto w-full max-w-md pt-10 sm:pt-16 px-1">
        <EventMembersOnly eventId={eventId} groups={groups} signedIn={signedIn === true} />
      </div>
    </div>
  );
}

/** "✓ 1 deltager" — on a phone "✓ 1", with the words for a screen reader. */
function RsvpCount({ label, count, icon }: { label: string; count: string; icon: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap" title={label}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {icon}
      </svg>
      <span className="max-sm:hidden">{label}</span>
      <span className="sm:hidden">
        <span aria-hidden="true">{count}</span>
        <span className="sr-only">{label}</span>
      </span>
    </span>
  );
}

