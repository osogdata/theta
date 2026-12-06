import type { components } from "@theta/api-client";

import type { EventDoc, RsvpStatus } from "./api";

/**
 * INVITE-ONLY EVENTS, THE ATTENDEE'S SIDE (spec
 * theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md) — the pure part,
 * no React Native, so scripts/check-attendance.cjs runs it under plain node.
 * The web's components/EventAttendanceRequest.tsx and
 * lib/hooks/useAttendanceRequest.ts.
 *
 * Every field is read with `?.`/`??`: an event the app cached (on disk, too)
 * before the server sent them has none, and an old server never will.
 */
export type AttendanceRequestState = components["schemas"]["AttendanceRequestState"];
export type MyAttendanceRequest = NonNullable<EventDoc["myAttendanceRequest"]>;

/** The note's limit, the server's (`PUT /events/{id}/attendance-request`). */
export const NOTE_MAX = 500;

/**
 * What the event page draws where the answer goes:
 *  - `pending` / `declined`: the reader's own request and where it stands;
 *  - `request`: invite-only and not on the list — "Anmod om at deltage";
 *  - `rsvp`: the ordinary button (on an invite-only event: listed, or already answered);
 *  - `join`: "Bliv medlem for at tilmelde dig" — never on an invite-only
 *    event, where joining a group would not let them in;
 *  - `removed`: a groupless event's organizers took the reader off it
 *    (OSO-1643, D8), so a calm line stands where the button would;
 *  - `none`: nothing.
 */
export type RsvpArea = "pending" | "declined" | "request" | "rsvp" | "join" | "removed" | "none";

type AreaEvent = Pick<EventDoc, "can" | "groups" | "myRsvp"> & {
  inviteOnly?: boolean;
  viewerRemoved?: boolean;
  myAttendanceRequest?: MyAttendanceRequest | null;
};

export function rsvpArea(e: AreaEvent): RsvpArea {
  if (e.viewerRemoved) return "removed";
  const request = e.myAttendanceRequest?.status;
  if (request === "pending") return "pending";
  if (request === "declined") return "declined";
  if (e.can.requestAttendance === true) return "request";
  if (e.can.rsvp) return "rsvp";
  if (e.inviteOnly) return "none";
  return e.groups.length > 0 ? "join" : "none";
}

const answered = (s: RsvpStatus | null | undefined) => s === "going" || s === "interested";

/** "Du er inviteret" beside the ordinary button: on the list and not going or interested yet (the web's rule). */
export function showInvitedHint(e: AreaEvent): boolean {
  return !!e.inviteOnly && rsvpArea(e) === "rsvp" && !answered(e.myRsvp);
}

/**
 * Who is coming, on an invite-only event, is for the editors and for the
 * people going or interested; everyone else sees the counts, and the list is
 * not asked for (the web's `attendeesHidden`).
 */
export function attendeesHidden(e: AreaEvent): boolean {
  return !!e.inviteOnly && e.can.manageAttendance !== true && !answered(e.myRsvp);
}

/** A refusal of the attendee list that comes anyway is drawn like a hidden one, never as an error. */
export function attendeesRefused(status: number | undefined): boolean {
  return status === 403 || status === 404;
}

/**
 * The answer of a send or a withdrawal, spliced into the cached event — as
 * an RSVP's `RsvpState` is — so the page turns at once; the re-read behind it
 * brings the rest. Until then a withdrawn request may be sent again, a sent
 * one may not be sent twice.
 */
export function applyAttendanceState<E extends { can: EventDoc["can"] }>(old: E | undefined, state: AttendanceRequestState): E | undefined {
  if (!old) return old;
  return {
    ...old,
    myAttendanceRequest: state.myAttendanceRequest,
    rsvpSummary: state.rsvpSummary,
    myRsvp: state.myRsvp,
    can: { ...old.can, requestAttendance: state.myAttendanceRequest === null && state.myRsvp === null },
  };
}

/** The note as sent: trimmed, and nothing for an empty one. */
export function noteToSend(note: string): string | null {
  const trimmed = note.trim();
  return trimmed === "" ? null : trimmed.slice(0, NOTE_MAX);
}

/**
 * Which of the web's sentences a refused request gets: a 409 (declined
 * meanwhile, or on the list after all) or a 403 means the page was stale —
 * it is re-read and says so; anything else is a plain failure.
 */
export function requestErrorKind(status: number | undefined): "conflict" | "failed" {
  return status === 409 || status === 403 ? "conflict" : "failed";
}

/*
 * THE EDITORS' SIDE (OSO-1269; the web's components/EventAttendanceRequests.tsx
 * and lib/hooks/useAttendanceRequests.ts): requests are decided one at a time
 * or ticked and decided together.
 */

/** The server takes at most this many people per decision (`POST …/attendance-requests/decisions`). */
export const DECISION_MAX = 200;

/**
 * More than `DECISION_MAX` goes in consecutive calls, as on the web. Each is
 * all or nothing on its own; a refusal stops the rest, and what went before
 * stays decided (the re-read shows it).
 */
export function decisionBatches<T>(userIds: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < userIds.length; i += DECISION_MAX) out.push(userIds.slice(i, i + DECISION_MAX));
  return out;
}

type DecisionResult = components["schemas"]["AttendanceDecisionResult"];

/** The last batch's counts on the cached event, so the "Anmodninger (N)" row and the tabs move at once. */
export function applyDecision<E extends object>(old: E | undefined, result: Pick<DecisionResult, "rsvpSummary" | "pendingRequestCount">): E | undefined {
  return old ? { ...old, rsvpSummary: result.rsvpSummary, pendingRequestCount: result.pendingRequestCount } : old;
}

/** What is ticked and still on screen: a decided row has left the list, and is not decided twice. */
export function tickedOnScreen<T>(rows: { user: { id: T } }[], selected: ReadonlySet<T>): T[] {
  return rows.filter((r) => selected.has(r.user.id)).map((r) => r.user.id);
}
