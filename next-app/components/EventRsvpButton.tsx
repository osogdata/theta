"use client";

import { useRef, useState } from "react";
import { isThetaError } from "@theta/api-client";
import { useV1Rsvp, type RsvpStatus } from "@/lib/hooks/useEvents";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/cEvents";
import attendance from "@/lib/i18n/messages/eventAttendance";
import { useVerificationGate } from "@/lib/hooks/useVerification";

const STATUS_OPTIONS = [
  { value: "going" as const, label: "going", icon: "check" },
  { value: "interested" as const, label: "interested", icon: "star" },
  { value: "not_going" as const, label: "notGoing", icon: "x" },
] as const;

/** Every face the button can show: no answer yet ("Tilmeld / Interesseret",
 *  naming the menu's maybe: people tapped the star count beside it, OSO-1547),
 *  then the three answers. The button's box is sized to fit the widest of them. */
const STATES = [{ value: null, label: "signUp", icon: "plus" }, ...STATUS_OPTIONS] as const;

/**
 * NO `onUpdate` CALLBACK AND NO OPTIMISTIC MIRROR.
 *
 * The RSVP response is the complete, authoritative `{rsvpSummary, myRsvp}`, and
 * `useV1Rsvp` splices it into the cached event — so the page renders from one
 * source instead of holding a local copy the server might refuse. Which it now
 * can: CAPACITY IS ENFORCED (`409 eventAtCapacity`), and under the old
 * optimistic state a refused `going` left the count raised.
 *
 * `"remove"` is gone from the vocabulary: withdrawing is `DELETE`, which the
 * hook takes as `null`.
 *
 * CAPACITY IS AN AFFORDANCE, NOT ONLY A REFUSAL. `can.rsvpGoing` is on the
 * Event representation for this one purpose — "`rsvpGoing` is the affordance
 * and the 409 is the refusal" (modules/events/capabilities.ts) — and nothing
 * read it: "Deltager" was offered on a full event exactly as on an empty one
 * and only failed on the round trip. It stays TRUE for whoever already holds a
 * seat, so disabling on it never takes an option away from the person who has
 * it; the current status is honoured regardless, since selecting it again is
 * how an RSVP is WITHDRAWN.
 *
 * ONE ANSWER AT A TIME. While one is in flight the button is `aria-busy`,
 * dimmed and does not open: a second pick on a slow network raced the first,
 * and re-picking the answer in flight sent a toggle from the stale
 * `currentStatus`. A pick puts focus back on the button, as Escape does —
 * the menu item it was on is gone.
 */
export function EventRsvpButton({
  eventId,
  currentStatus,
  canRsvpGoing,
  joinGroup = false,
  inlineError = false,
}: {
  eventId: number;
  currentStatus: RsvpStatus | null;
  /** `event.can.rsvpGoing` — false when the event is at capacity. */
  canRsvpGoing: boolean;
  /** "Bliv også medlem af …" is ticked (OSO-785): an answer joins the sign-up group too. */
  joinGroup?: boolean;
  /**
   * The error in the flow, under the button, rather than floating below it:
   * the feed card (OSO-1236), where a floating one lands on the card's edge
   * and the next card.
   */
  inlineError?: boolean;
}) {
  const t = useT(m);
  const tc = useT(common);
  const ta = useT(attendance);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const ref = useDismissable<HTMLDivElement>(open, () => setOpen(false), { returnFocus: triggerRef });
  const rsvpMutation = useV1Rsvp(eventId, { joinGroup });
  const { intercept } = useVerificationGate();

  const current = STATUS_OPTIONS.find((o) => o.value === currentStatus);

  function handleSelect(value: RsvpStatus) {
    if (rsvpMutation.isPending) return;
    triggerRef.current?.focus();
    setOpen(false);
    setError(null);
    rsvpMutation.mutate(value === currentStatus ? null : value, {
      onError: (err) => {
        setError(
          isThetaError(err, "eventAtCapacity")
            ? t.fullyBooked
            : isThetaError(err, "membershipRequired")
              ? t.membershipRequired
              : // Invite-only, and not (or no longer) on the list: the re-read
                // event offers the request instead (`useV1Rsvp`).
                isThetaError(err, "approvalRequired")
                ? ta.approvalRequired
                : tc.somethingWentWrongTryAgain,
        );
      },
    });
  }

  return (
    <div className="relative" ref={ref}>
      {/* THE SAME BOX IN EVERY STATE. Every state has a 1px border (the
          filled "going" one a transparent one), so the height never changes,
          and every state's icon and label sit stacked in one grid cell — only
          the current one visible — so the button is always as wide as the
          widest of them and nothing beside it moves when the answer changes. */}
      <button
        ref={triggerRef}
        onClick={() => {
          // OSO-1577: read-only until verified. With an answer already given the
          // menu still opens, since taking it back is allowed.
          if (currentStatus == null && intercept()) return;
          if (!rsvpMutation.isPending) setOpen((prev) => !prev);
        }}
        aria-busy={rsvpMutation.isPending || undefined}
        aria-expanded={open}
        aria-haspopup="true"
        className={`hc-edge flex min-h-11 items-center gap-1 px-4 py-2 text-sm font-medium rounded-lg border transition-colors aria-busy:opacity-60 ${
          // Green yes, amber maybe, red no — and each its own icon, for whoever
          // cannot tell the colours apart. The words at 7:1 or more on their
          // pale ground and its hover, in every look (WCAG 1.4.6, OSO-1698).
          currentStatus === "going"
            ? "bg-havgroen-50 dark:bg-havgroen-950 text-havgroen-900 dark:text-havgroen-200 border-havgroen-200 dark:border-havgroen-700 hover:bg-havgroen-100 dark:hover:bg-havgroen-900 dark:hover:text-havgroen-100"
            : currentStatus === "interested"
              ? "bg-amber-50 dark:bg-amber-950 text-amber-900 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900 dark:hover:text-amber-100"
              : currentStatus === "not_going"
                ? "bg-red-50 dark:bg-red-950 text-red-900 dark:text-red-300 border-red-200 dark:border-red-800 hover:bg-red-100 dark:hover:bg-red-900 dark:hover:text-red-100"
                : "bg-primary-muted text-primary-muted-foreground border-violet-200 dark:border-violet-800 hover:bg-violet-100 dark:hover:bg-violet-900"
        }`}
      >
        <span className="grid">
          {STATES.map((state) => {
            const shown = (current?.value ?? null) === state.value;
            return (
              <span
                key={state.value ?? "none"}
                aria-hidden={!shown || undefined}
                className={`[grid-area:1/1] flex items-center gap-2 ${shown ? "" : "invisible"}`}
              >
                <RsvpIcon icon={state.icon} />
                {t[state.label]}
              </span>
            );
          })}
        </span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="ml-1">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {error && (
        <p
          role="alert"
          className={inlineError ? "mt-2 text-xs text-destructive" : "absolute left-0 top-full mt-1 w-64 text-xs text-destructive z-50"}
        >
          {error}
        </p>
      )}

      {open && (
        // On a card at the fold of a chat's thread, the thread scrolls the list into view (OSO-1612).
        <div className="absolute left-0 top-full mt-1 w-48 bg-surface rounded-xl border border-border shadow-lg z-50 overflow-hidden">
          {STATUS_OPTIONS.map((option) => {
            // The seat-holder keeps their own option — pressing it withdraws.
            const full =
              option.value === "going" && !canRsvpGoing && currentStatus !== "going";
            return (
            <button
              key={option.value}
              onClick={() => handleSelect(option.value)}
              disabled={full}
              title={full ? t.fullyBooked : undefined}
              className={`w-full min-h-11 flex items-center gap-2.5 px-4 py-2.5 text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                option.value === currentStatus
                  ? "text-primary bg-primary-muted [.dark.high-contrast_&]:text-primary-muted-foreground"
                  : "text-foreground hover:bg-muted"
              }`}
            >
              <RsvpIcon icon={option.icon} />
              {t[option.label]}
              {option.value === currentStatus ? (
                <span className="ml-auto text-xs text-subtle-foreground">{t.removeHint}</span>
              ) : full ? (
                <span className="ml-auto text-xs text-subtle-foreground">{t.fullyBookedHint}</span>
              ) : null}
            </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The answer's own shape — a tick, a star, a cross, a plus — so it is told by more than its colour. */
function RsvpIcon({ icon }: { icon: (typeof STATES)[number]["icon"] }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icon === "check" && <polyline points="20 6 9 17 4 12" />}
      {icon === "star" && (
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      )}
      {icon === "x" && (
        <>
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </>
      )}
      {icon === "plus" && (
        <>
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </>
      )}
    </svg>
  );
}
