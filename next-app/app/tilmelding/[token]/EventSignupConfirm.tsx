"use client";

import { useState } from "react";
import { isThetaError } from "@theta/api-client";
import { redeemEventSignup } from "@/lib/api/session";
import { formatFullDate, formatTime } from "@/lib/dates";
import { useV1Event } from "@/lib/hooks/useEvents";
import { useTitle } from "@/lib/hooks/useTitle";
import { useAdoptAccountLocale, useLocale, useT } from "@/lib/i18n/client";
import auth from "@/lib/i18n/messages/auth";
import m from "@/lib/i18n/messages/eventSignup";
import attendance from "@/lib/i18n/messages/eventAttendance";
import { AUTH_HEADING, AuthCard, buttonClass, errorClass, secondaryButtonClass } from "@/app/login/AuthCard";
import { safeRedirect } from "@/app/login/redirect";
import type { EventAnswer } from "./answer";

/**
 * "Bekræft tilmelding" (OSO-785). A BUTTON, NOT A REDIRECT — a mail scanner
 * opens every link before the person does, and a page that confirmed on load
 * would activate the account and answer the event on the scanner's behalf.
 *
 * The press activates a new account (no password: it signs in by mail from
 * then on) or just signs an existing one in, and answers the event; then a
 * full load onto the event,
 * whose banner says how it went. Only a sign-up that could not be honoured —
 * open sign-up switched off meanwhile — is said here, since the event may no
 * longer open.
 *
 * INVITE-ONLY (2026-10-30): an address not on the invite list became an
 * attendance request (`requestPending`; `outcome` is then `failed`, the enum
 * is not widened). That is said here too — "Din anmodning er sendt" — with
 * the way on to the event, which shows the pending request.
 */
export function EventSignupConfirm({
  token,
  eventId,
  answered = null,
}: {
  token: string;
  eventId: number | null;
  /** Confirmed already, from the two-step screen (`./answer.ts`). */
  answered?: EventAnswer | null;
}) {
  const t = useT(m);
  const a = useT(auth);
  const ta = useT(attendance);
  const locale = useLocale();
  useTitle(t.confirmTitle);
  // The public event, as anybody with its link reads it; absent if it no longer opens.
  const { data: event } = useV1Event(eventId ?? 0);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [closedAt, setClosedAt] = useState<string | null>(answered?.kind === "closed" ? answered.to : null);
  const [requestedAt, setRequestedAt] = useState<string | null>(answered?.kind === "requested" ? answered.to : null);
  const adopt = useAdoptAccountLocale();

  async function confirm() {
    setError(null);
    setLoading(true);
    try {
      const { user, outcome, redirect, requestPending } = await redeemEventSignup(token);
      // Before `GET /me` hears it, so the closed screen is not reloaded away;
      // the landing page loads in it, once (OSO-1166).
      adopt(user.locale);
      const to = safeRedirect(redirect);
      if (requestPending) {
        setRequestedAt(to);
        setLoading(false);
        return;
      }
      if (outcome === "closed") {
        setClosedAt(to);
        setLoading(false);
        return;
      }
      // A full load: the session is new, and nothing cached for the old one may survive.
      window.location.replace(to);
    } catch (err) {
      if (isThetaError(err, "gone")) setGone(true);
      setError(
        isThetaError(err, "gone")
          ? (eventId != null ? t.linkGone : t.linkGoneNoEvent)
          : isThetaError(err, "rateLimited")
            ? a.rateLimited
            : a.somethingWentWrong,
      );
      setLoading(false);
    }
  }

  const eventPath = eventId != null ? `/begivenheder/${eventId}` : "/login";

  return (
    <AuthCard>
      <h1 className={`${AUTH_HEADING} mb-6`}>{t.confirmTitle}</h1>
      {event && (
        <div className="mb-4">
          <p className="font-medium text-foreground">{event.title}</p>
          <p className="text-sm text-muted-foreground">
            {formatFullDate(event.startsAt, locale)} · {formatTime(event.startsAt, locale)}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className={`${errorClass} mb-4`}>
          {error}
        </p>
      )}
      {requestedAt ? (
        <>
          <div role="status" className="mb-4 space-y-1">
            <p className="font-medium text-foreground">{ta.requestSentHeading}</p>
            <p className="text-sm text-muted-foreground">{ta.requestSentBody}</p>
          </div>
          {/* A full load, as after a confirm: the session is new. */}
          <a href={requestedAt} className={buttonClass}>
            {requestedAt.startsWith("/begivenheder/") ? ta.toEvent : t.toFeed}
          </a>
        </>
      ) : closedAt ? (
        <>
          <p role="status" className="text-sm text-foreground mb-4">{t.closedSignedIn}</p>
          {/* A full load, as after a confirm: the session is new. */}
          <a href={closedAt} className={buttonClass}>
            {closedAt.startsWith("/begivenheder/") ? t.toEvent : t.toFeed}
          </a>
        </>
      ) : gone ? (
        <a href={eventPath} className={secondaryButtonClass}>
          {eventId != null ? t.toEvent : a.signIn}
        </a>
      ) : (
        <>
          <p className="text-sm text-muted-foreground mb-4">{t.confirmIntro}</p>
          <button type="button" onClick={confirm} disabled={loading} className={buttonClass}>
            {loading ? t.confirming : t.confirm}
          </button>
        </>
      )}
    </AuthCard>
  );
}
