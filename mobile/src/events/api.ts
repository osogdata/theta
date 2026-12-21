import type { components } from "@theta/api-client";

import type { Call } from "../post/api";
import type { Envelope } from "../dm/types";
import type { EventsParams } from "./filters";
import type { ThetaEvent } from "../group/api";

type S = components["schemas"];
export type Rsvp = S["Rsvp"];
export type RsvpState = S["RsvpState"];
export type RsvpStatus = Rsvp["status"];
export type AttendanceRequest = S["AttendanceRequest"];
export type AttendanceRequestStatus = AttendanceRequest["status"];
export type NamedInvitee = S["NamedInvitee"];

/** OSO-1283: a change to a date of a series, for it alone or for it and every later date. */
export type SeriesScope = "one" | "following";

/**
 * A page of the Begivenheder list's `meta` with a place given (OSO-2357): the
 * point the distances are measured from (`null`: no usable profile area, so
 * no place), and on the first page the events matching the rest with no
 * place, counted to 100 (`unplacedMore`: more than that).
 */
export type EventsMeta = Pick<S["ResponseMeta"], "origin" | "unplacedCount" | "unplacedMore">;

/** An event as the event page draws it; `descriptionBlocks` (OSO-838) is rendered like a post body. */
export type EventDoc = ThetaEvent;

/** The event list and page's calls, spread into `createApi` (src/dm/api.ts). `event(id)` is `groupCalls`'. */
export function eventCalls(call: Call) {
  return {
    /** One collection (§2.14): `?group=` for a group's, nothing for everything the reader may see. */
    events: (q: { group?: string; past?: boolean; limit?: number; cursor?: string }) =>
      call<EventDoc[]>({
        method: "GET",
        path: "/events",
        query: {
          ...(q.group ? { group: q.group } : {}),
          ...(q.past ? { past: "true" } : {}),
          ...(q.limit ? { limit: String(q.limit) } : {}),
          ...(q.cursor ? { cursor: q.cursor } : {}),
        },
      }),
    /**
     * The Begivenheder tab's list (OSO-2357): Mine, a place and a distance, a
     * time window, the order (filters.ts `eventsParams`). With a place, `meta`
     * says where the distances are from and how many events have no place.
     */
    filteredEvents: (q: EventsParams & { limit?: number; cursor?: string }) =>
      call<EventDoc[]>({
        method: "GET",
        path: "/events",
        query: {
          ...q,
          past: q.past ? "true" : undefined,
          placed: q.placed === false ? "false" : undefined,
        },
      }) as Promise<Omit<Envelope<EventDoc[]>, "meta"> & { meta: EventsMeta }>,
    /** Address and town search (Bifrost, at most 8 hits): Begivenheder's Sted. `q` is personal data, so it is never stored. */
    searchPlaces: (q: string) => call<S["PlaceHit"][]>({ method: "GET", path: "/places/search", query: { q } }),
    /** Signed-in only (OSO-695). */
    eventRsvps: (id: number, status: "going" | "interested", cursor?: string) =>
      call<Rsvp[]>({ method: "GET", path: `/events/${id}/rsvps`, query: { status, ...(cursor ? { cursor } : {}) } }),
    /** `null` withdraws (DELETE). Both answer the complete, authoritative summary. */
    rsvp: (id: number, status: RsvpStatus | null) =>
      status
        ? call<RsvpState>({ method: "PUT", path: `/events/${id}/rsvp`, body: { status } })
        : call<RsvpState>({ method: "DELETE", path: `/events/${id}/rsvp` }),
    /**
     * Invite-only, not on the list (spec 2026-10-30): ask the organisers, with
     * an optional note (≤ 500); again on a pending request updates its note.
     * Both answer `AttendanceRequestState` (src/events/attendance.ts).
     */
    requestAttendance: (id: number, note: string | null) =>
      call<S["AttendanceRequestState"]>({ method: "PUT", path: `/events/${id}/attendance-request`, body: { note } }),
    /** Withdraws a pending request; a declined one stays (200, unchanged). */
    withdrawAttendanceRequest: (id: number) =>
      call<S["AttendanceRequestState"]>({ method: "DELETE", path: `/events/${id}/attendance-request` }),
    /** The editors' (`can.manageAttendance`, OSO-1269): pending or declined requests, oldest first, cursor-paged. */
    attendanceRequests: (id: number, status: AttendanceRequestStatus, cursor?: string) =>
      call<S["AttendanceRequest"][]>({ method: "GET", path: `/events/${id}/attendance-requests`, query: { status, ...(cursor ? { cursor } : {}) } }),
    /**
     * Approve (a request, or an earlier decline) or decline (a request, or an
     * attendee: how an editor removes somebody), ≤ 200 people, all or nothing
     * against capacity (409 eventAtCapacity). `message` is decline only.
     */
    decideAttendance: (id: number, body: S["AttendanceDecisionBodyInput"]) =>
      call<S["AttendanceDecisionResult"]>({ method: "POST", path: `/events/${id}/attendance-requests/decisions`, body }),
    /** `scope` (OSO-1283): "following" cancels every later date of the series too. */
    deleteEvent: (id: number, scope?: SeriesScope) =>
      call<null>({ method: "DELETE", path: `/events/${id}`, ...(scope ? { query: { scope } } : {}) }),
    /** OSO-1228: the reader's notifications about the event, off (`true`) or on again. */
    muteEvent: (id: number, muted: boolean) =>
      call<null>({ method: muted ? "PUT" : "DELETE", path: `/events/${id}/mute` }),
    /**
     * For an event this reader may not see: the groups it is for, names only —
     * so the page can say whose members it is for and offer to join. A 404
     * when there is no group to name (deleted, never there, or only Skjult).
     */
    eventHostGroups: (id: number) => call<S["GroupSummary"][]>({ method: "GET", path: `/events/${id}/host-groups` }),
    /**
     * Names only what changes (§1.7): a new cover (an upload scoped to one of
     * the event's groups), or a part of the form (formRules.ts `patchOf`).
     */
    updateEvent: (id: number, patch: S["UpdateEventBodyInput"], scope?: SeriesScope) =>
      call<EventDoc>({ method: "PATCH", path: `/events/${id}`, body: patch, ...(scope ? { query: { scope } } : {}) }),
    /**
     * Opret begivenhed (OSO-1268). The key is the caller's (D13), bound to
     * the payload, so a retry of the same form after an answer that never
     * came is replayed rather than made twice.
     */
    createEvent: (body: S["CreateEventBodyInput"], idempotencyKey: string) =>
      call<EventDoc>({ method: "POST", path: "/events", body, idempotencyKey }),
    /** OSO-1228: a co-editor added (`true`) or removed; `can.manageEditors`. The event re-read shows the list. */
    setEventEditor: (id: number, userId: number, editor: boolean) =>
      call<null>({ method: editor ? "PUT" : "DELETE", path: `/events/${id}/editors/${userId}` }),
    /**
     * OSO-1643 (D8), a groupless event's organizers (`can.removeAttendees`):
     * take a person off it (`true`: their answer goes, and they can neither
     * answer again nor read the discussion) or undo that. Both idempotent.
     */
    setEventRemoval: (id: number, userId: number, removed: boolean) =>
      call<null>({ method: removed ? "PUT" : "DELETE", path: `/events/${id}/removals/${userId}` }),
    /** Who the organizers removed, newest first; organizers only. */
    eventRemovals: (id: number) => call<S["EventRemoval"][]>({ method: "GET", path: `/events/${id}/removals` }),
    /** OSO-1643 (D10): whom a groupless event's discussion can @-mention; a 404 for a group event. */
    eventMentionCandidates: (id: number) => call<S["UserSummary"][]>({ method: "GET", path: `/events/${id}/mention-candidates` }),
    /** Inviter personer (OSO-2342): who the organizers (`can.edit`) invited by name, A-Å, with each one's status. */
    peopleInvites: (id: number) => call<S["NamedInviteeList"]>({ method: "GET", path: `/events/${id}/people-invites` }),
    /**
     * ≤ 50 at a time. Anybody the server will not invite is left out without a
     * word, so `added` may be fewer than sent; over a daily cap a 429 or 422
     * with a Danish message to show as it is.
     */
    invitePeople: (id: number, userIds: number[]) =>
      call<S["InvitePeopleResult"]>({ method: "POST", path: `/events/${id}/people-invites`, body: { userIds } }),
    /** Takes a named invite back; the person is not told. Answers the list. */
    withdrawPeopleInvite: (id: number, userId: number) =>
      call<S["NamedInviteeList"]>({ method: "DELETE", path: `/events/${id}/people-invites/${userId}` }),
    /** An invite-only event's list of invited e-mails (`can.manageAttendance`). */
    eventInvitees: (id: number) => call<S["InviteeList"]>({ method: "GET", path: `/events/${id}/invitees` }),
    /** REPLACES the list; adding an address approves that person's pending request. */
    saveEventInvitees: (id: number, emails: string[], scope?: SeriesScope) =>
      call<S["ReplaceInviteesResult"]>({ method: "PUT", path: `/events/${id}/invitees`, body: { emails }, ...(scope ? { query: { scope } } : {}) }),
  };
}
