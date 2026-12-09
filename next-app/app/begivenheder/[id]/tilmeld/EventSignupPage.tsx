"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { isThetaError } from "@theta/api-client";
import { EventSignupForm, GuestSignupForm } from "@/components/EventSignupForm";
import gate from "@/lib/i18n/messages/verificationGate";
import { EventAttendanceRequest } from "@/components/EventAttendanceRequest";
import { EventInviteOnlyBadge } from "@/components/EventInviteOnlyBadge";
import { organizers } from "@/components/EventOrganizers";
import { HaveAccount } from "@/components/HaveAccount";
import { SigningUpAs } from "@/components/SigningUpAs";
import { RichContent } from "@/components/RichContent";
import { EventFaq } from "@/components/EventFaq";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Loader } from "@/components/ui/Loading";
import { cn } from "@/components/ui/cn";
import { ThetaMark } from "@/components/ThetaMark";
import { formatFullDate, formatTime } from "@/lib/dates";
import { useV1Event, useV1Rsvp } from "@/lib/hooks/useEvents";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { useHydrated } from "@/lib/hooks/useHydrated";
import { MENTION_PILL } from "@/lib/mentionPill";
import { HYPHENATE_CLASS, softHyphenate } from "@/lib/softHyphenate";
import { eventSignupPagePath } from "@/lib/standalonePages";
import { useLocale, useT } from "@/lib/i18n/client";
import cEvents from "@/lib/i18n/messages/cEvents";
import common from "@/lib/i18n/messages/common";
import events from "@/lib/i18n/messages/events";
import m from "@/lib/i18n/messages/eventSignup";
import attendance from "@/lib/i18n/messages/eventAttendance";
import { locationHref } from "@/lib/locationHref";
import { EventMap } from "@/components/EventMap";
import { scrollBehavior } from "@/lib/scrollBehavior";
import { useVerificationGate } from "@/lib/hooks/useVerification";

/**
 * AN EVENT'S SIGN-UP PAGE, ON ITS OWN (OSO-785) — `/begivenheder/{id}/tilmeld`.
 *
 * The link an organizer hands out to people who have never seen Theta: the
 * event and a way to sign up, and nothing else — no site header, no side menu
 * (`lib/standalonePages.ts`), no discussion, no list of who is coming. Those
 * are on the event's own page, where the confirmation mail lands.
 *
 * WHAT IT ASKS FOR IS THE EVENT PAGE'S: the same `GET /events/{id}`, so the
 * same 404 for an event this reader may not open, and the same forms — the
 * signed-out form (`EventSignupForm`) and, signed in, the RSVP button.
 *
 * THE FORM IS AT THE BOTTOM, under the description and the FAQ, and on a long
 * event that is a lot of scrolling away. So while it is still below the screen
 * a bar along the bottom says "Tilmeld dig" and takes the reader down to it.
 */
export function EventSignupPage({ eventId }: { eventId: number }) {
  const t = useT(m);
  const te = useT(events);
  const tc = useT(cEvents);
  const tco = useT(common);
  const locale = useLocale();
  const { data: event, isLoading, error, refetch } = useV1Event(eventId);
  const signedIn = useSignedIn();
  const { readOnly } = useVerificationGate();
  const tg = useT(gate);
  const [joinSignupGroup, setJoinSignupGroup] = useState(true);
  const [signupClosed, setSignupClosed] = useState(false);
  const [signupEl, setSignupEl] = useState<HTMLDivElement | null>(null);
  const signupBelow = useBelowScreen(signupEl);

  if (isLoading) {
    return (
      <Frame>
        <Loader />
        <BrowserCannotHint />
      </Frame>
    );
  }

  // A read that failed is not "findes ikke": this link is handed to strangers.
  if (!event && error && !isThetaError(error, "notFound")) {
    return (
      <Frame>
        <div className="p-5 sm:p-8 space-y-3">
          <p role="alert" className="text-foreground">{tco.somethingWentWrong}</p>
          <Button type="button" variant="outline" onClick={() => void refetch()}>
            {tco.tryAgain}
          </Button>
        </div>
      </Frame>
    );
  }

  if (!event) {
    return (
      <Frame>
        <div className="p-5 sm:p-8">
          <p className="text-foreground">{t.notFound}</p>
        </div>
      </Frame>
    );
  }

  const here = eventSignupPagePath(event.id);
  const eventPath = `/begivenheder/${event.id}`;
  const going = event.rsvpSummary.goingCount;
  const full = event.capacity != null && going >= event.capacity;
  const myRsvp = event.myRsvp ?? null;
  const answered = myRsvp === "going" || myRsvp === "interested";
  const offerSignupGroup = (event.signupGroup?.offerJoin ?? false) && !answered;
  const start = new Date(event.startsAt);
  // The event page's organizers (OSO-1228): its group, or its people.
  const by = organizers(event).map((o) => o.name).join(", ");
  const date = formatFullDate(event.startsAt, locale);

  const seeEvent = (
    <Link href={eventPath} className="text-sm font-medium text-primary hover:underline">
      {t.seeEvent}
    </Link>
  );

  /**
   * OSO-1577: signed in but read-only until verified. The app opens this page
   * for exactly them. Where anybody may sign up they do so as a guest, as on
   * the event's own page: the signed-in button would only be refused.
   */
  const guest = readOnly && event.openSignup && event.isPubliclyVisible && !answered && !event.myAttendanceRequest;
  const SignupForm = guest ? GuestSignupForm : EventSignupForm;

  let signup: React.ReactNode;
  // Whether there is anything to sign up WITH: the form, or the button. "Lukket"
  // and "fuld" are not worth a bar.
  let canSignUp = false;
  if (signedIn === undefined) {
    // Signed in or not is a moment away: the button's room, empty.
    signup = <div className="h-10" />;
  } else if (signedIn && !guest && (event.myAttendanceRequest || event.can.requestAttendance)) {
    // Invite-only and not on the list (2026-10-30): a request, or where it stands.
    canSignUp = event.can.requestAttendance;
    signup = (
      <div className="space-y-3">
        <SigningUpAs label={t.signingUpAs} />
        <EventAttendanceRequest
          eventId={event.id}
          request={event.myAttendanceRequest}
          canRequest={event.can.requestAttendance}
          question={event.requestQuestion}
        />
        <div>{seeEvent}</div>
      </div>
    );
  } else if (signedIn && !guest) {
    canSignUp = canSignUpSignedIn(event, myRsvp);
    signup = (
      <div className="space-y-3">
        {answered && (
          <p role="status" className="font-semibold text-foreground">
            {myRsvp === "going" ? t.signedUp : t.youAreInterested}
          </p>
        )}
        {/* Not yet going and allowed to answer: one big button, not the event page's menu. */}
        {canSignUpSignedIn(event, myRsvp) ? (
          <>
            {!event.can.rsvpGoing && <p className="font-medium text-foreground">{t.full}</p>}
            {offerSignupGroup && event.signupGroup && (
              <Checkbox
                checked={joinSignupGroup}
                onChange={() => setJoinSignupGroup((v) => !v)}
                label={
                  event.signupGroup.joinsAsRequest
                    ? te.alsoAskToJoinGroup(event.signupGroup.name)
                    : te.alsoJoinGroup(event.signupGroup.name)
                }
              />
            )}
            <SigningUpAs label={t.signingUpAs} />
            <SignUpButton
              eventId={event.id}
              status={event.can.rsvpGoing ? "going" : "interested"}
              joinGroup={offerSignupGroup && joinSignupGroup}
            />
          </>
        ) : (
          !answered && <p className="text-sm text-foreground">{t.closed}</p>
        )}
        <div>{seeEvent}</div>
      </div>
    );
  } else if (!event.openSignup || signupClosed) {
    signup = (
      <div className="space-y-3">
        <p role="status" className="font-medium text-foreground">{t.closed}</p>
        {!guest && <HaveAccount here={here} />}
      </div>
    );
  } else if (full) {
    signup = (
      <div className="space-y-3">
        <p role="status" className="font-medium text-foreground">{t.full}</p>
        {!guest && <HaveAccount here={here} />}
      </div>
    );
  } else {
    canSignUp = true;
    signup = (
      <>
        {guest && <p className="mb-3 text-sm text-muted-foreground">{tg.guestSignupHint}</p>}
        <SignupForm
          eventId={event.id}
          signupGroup={event.signupGroup}
          here={here}
          wide
          inviteOnly={event.inviteOnly}
          onClosed={() => setSignupClosed(true)}
        />
      </>
    );
  }

  const toSignup = () => {
    if (!signupEl) return;
    signupEl.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    // Where a keyboard or screen reader goes next, too — without a second jump.
    signupEl.focus({ preventScroll: true });
  };

  return (
    <Frame
      bar={
        canSignUp && (
          <SignupBar shown={signupBelow} title={event.title} when={date} onClick={toSignup} />
        )
      }
    >
      <div className="aspect-[2/1] w-full overflow-hidden">
        {event.coverUrl ? (
          <img src={event.coverUrl} alt="" className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full bg-violet-400" />
        )}
      </div>

      <div className="p-5 sm:p-8">
        <div className="flex items-start gap-4">
          <div aria-hidden className="shrink-0 rounded-xl border border-border bg-surface-2 px-3 py-2 text-center min-w-14">
            <div className="text-xs font-bold uppercase text-destructive leading-tight">{tc.monthShort(start.getMonth())}</div>
            <div className="text-2xl font-bold text-foreground leading-tight">{start.getDate()}</div>
          </div>
          <div className="min-w-0">
            {by && <p className="text-sm font-medium text-primary">{t.organizedBy(by)}</p>}
            {event.inviteOnly && <EventInviteOnlyBadge className="mt-1" />}
            <h1 aria-label={event.title} className={`mt-0.5 text-2xl sm:text-3xl font-bold text-foreground ${HYPHENATE_CLASS}`}>
              {softHyphenate(event.title)}
            </h1>
          </div>
        </div>

        <ul className="mt-5 space-y-2 text-sm text-foreground">
          <InfoRow icon={<><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></>}>
            {`${date.charAt(0).toUpperCase()}${date.slice(1)}`}
          </InfoRow>
          <InfoRow icon={<><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></>}>
            {formatTime(event.startsAt, locale)}
            {event.endsAt && ` - ${formatTime(event.endsAt, locale)}`}
          </InfoRow>
          {event.location && (
            <InfoRow icon={<><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></>}>
              {locationHref(event.locationUrl) ? (
                <a href={locationHref(event.locationUrl)!} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                  {event.location}
                </a>
              ) : (
                event.location
              )}
            </InfoRow>
          )}
          {event.point && event.address && <li className="pl-[26px] -mt-1 text-muted-foreground">{event.address}</li>}
          {event.capacity != null && !full && (
            <InfoRow icon={<><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>}>
              {t.seatsLeft(event.capacity - going)}
            </InfoRow>
          )}
        </ul>
        {event.point && <EventMap point={event.point} address={event.address ?? null} />}

        {event.description &&
          (event.descriptionHtml ? (
            <RichContent
              density="post"
              html={event.descriptionHtml}
              className={cn("prose mt-5 text-foreground", MENTION_PILL)}
            />
          ) : (
            <p className="mt-5 text-foreground whitespace-pre-wrap">{event.description}</p>
          ))}

        {event.faq.length > 0 && <EventFaq faq={event.faq} className="mt-5" />}

        <div ref={setSignupEl} tabIndex={-1} className="mt-6 pt-6 border-t border-border scroll-mt-6 outline-none">
          {signup}
        </div>
      </div>
    </Frame>
  );
}

/** Signed in, and the button is there to press: not going yet, and not stuck at interested. */
function canSignUpSignedIn(event: { can: { rsvp: boolean; rsvpGoing: boolean } }, myRsvp: string | null) {
  return event.can.rsvp && myRsvp !== "going" && !(myRsvp === "interested" && !event.can.rsvpGoing);
}

/**
 * Whether `el` is still below the screen — not on it, and not scrolled past.
 * The bottom margin is the bar's height: the form peeking out from under the
 * bar is not the form on screen.
 */
function useBelowScreen(el: HTMLElement | null) {
  const [below, setBelow] = useState(false);
  useEffect(() => {
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => setBelow(!entry.isIntersecting && entry.boundingClientRect.top > 0),
      { rootMargin: "0px 0px -80px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [el]);
  return below;
}

/**
 * The bar along the bottom while the form is out of sight. It stays in the
 * page and slides away rather than unmounting, so it can slide back; `inert`
 * keeps it out of the tab order and away from screen readers meanwhile.
 */
function SignupBar({ shown, title, when, onClick }: { shown: boolean; title: string; when: string; onClick: () => void }) {
  const t = useT(m);
  return (
    <div
      inert={!shown}
      data-bottom-bar={shown || undefined}
      className={cn(
        "fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/95 backdrop-blur",
        "pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 px-4",
        "transition-transform duration-300 ease-out motion-reduce:transition-none",
        shown ? "translate-y-0" : "translate-y-full",
      )}
    >
      <div className="mx-auto flex w-full max-w-[50rem] items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-foreground">{title}</p>
          <p className="truncate text-sm text-muted-foreground">{`${when.charAt(0).toUpperCase()}${when.slice(1)}`}</p>
        </div>
        <Button type="button" size="lg" onClick={onClick} className="shrink-0">
          {t.formHeading}
        </Button>
      </div>
    </div>
  );
}

/**
 * WHEN THE PAGE NEVER COMES TO LIFE (2026-11-18). The server sends only the
 * frame and an empty loader; the event is read in the browser. A browser that
 * cannot run the scripts — older than Chrome/Edge/Firefox 111 or Safari 16.4,
 * or with JavaScript off — is left with an empty white card and no word why,
 * on the one page we hand to people who have never seen Theta.
 *
 * So the server's HTML carries a line saying to try another browser. It fades
 * in after a few seconds by CSS alone (no script needed), and the first render
 * after hydration drops it: wherever the scripts run, nobody sees it. A browser
 * too old for the CSS shows it at once, which is the right way to fail.
 */
function BrowserCannotHint() {
  const t = useT(m);
  if (useHydrated()) return null;
  return (
    <p className="-mt-6 px-5 pb-8 sm:px-8 text-center text-sm text-muted-foreground animate-[fade-in_0.3s_ease-out_5s_both]">
      {t.browserCannot}
    </p>
  );
}

/** The page: one card in the middle of the screen, and who it comes from under it. */
function Frame({ children, bar }: { children: React.ReactNode; bar?: React.ReactNode }) {
  const t = useT(m);
  return (
    <div className="min-h-dvh bg-ground px-4 py-6 sm:py-12">
      <div className="mx-auto w-full max-w-[50rem]">
        <article className="overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">{children}</article>
        <footer className="mt-6 flex flex-col items-center gap-2 text-center">
          <Link href="/" className="flex items-center gap-2">
            <ThetaMark className="h-6 w-6" />
            <span
              className="text-2xl leading-none tracking-tight text-primary"
              style={{ fontFamily: "Neureal, var(--font-inter), sans-serif" }}
            >
              Theta{/* i18n-ignore: the product name */}
            </span>
          </Link>
          <p className="text-xs text-muted-foreground max-w-sm">{t.poweredBy}</p>
        </footer>
      </div>
      {bar}
    </div>
  );
}

function InfoRow({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2.5">
      <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted-foreground">
        {icon}
      </svg>
      <span>{children}</span>
    </li>
  );
}

/**
 * "Tilmeld" as one button, signed in: going, or interested when the event is
 * full. The event page's menu (going / interested / not going) hid the answer
 * behind a chevron, and here the one question is whether to come.
 */
function SignUpButton({ eventId, status, joinGroup }: { eventId: number; status: "going" | "interested"; joinGroup: boolean }) {
  const t = useT(m);
  const tco = useT(common);
  const ta = useT(attendance);
  const rsvp = useV1Rsvp(eventId, { joinGroup });
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="lg"
        disabled={rsvp.isPending}
        onClick={() => {
          setError(null);
          rsvp.mutate(status, {
            onError: (err) =>
              setError(
                isThetaError(err, "eventAtCapacity")
                  ? t.full
                  : isThetaError(err, "approvalRequired")
                    ? ta.approvalRequired
                    : tco.somethingWentWrongTryAgain,
              ),
          });
        }}
      >
        {status === "going" ? t.submit : t.signUpInterested}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2">
          {error}
        </p>
      )}
    </div>
  );
}
