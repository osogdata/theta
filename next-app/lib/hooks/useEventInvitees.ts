"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { components, EntityId } from "@theta/api-client";
import { dataOf, thetaApi } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";

/**
 * AN INVITE-ONLY EVENT'S LIST OF INVITED E-MAILS (invite-only events spec) —
 * editors only (`can.manageAttendance`). One document, not paged: a few
 * thousand rows at most, and the editor's diff needs all of them.
 *
 * Saving REPLACES the list. Adding an address auto-approves that person's
 * pending request, so a save can change the counts, the attendees and the
 * requests as well as the list: all of them are re-read.
 */

export type InviteeList = components["schemas"]["InviteeList"];
export type InviteeStatus = InviteeList["invitees"][number]["status"];
export type SavedInviteeList = components["schemas"]["ReplaceInviteesResult"];

export const eventInviteesKey = (eventId: number) => ["v1", "event-invitees", eventId] as const;

export function useEventInvitees(eventId: number, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: eventInviteesKey(eventId),
    queryFn: () =>
      thetaApi.http
        .GET("/events/{id}/invitees", { params: { path: { id: eventId } } })
        .then(dataOf<InviteeList>),
    enabled: eventId > 0 && (options.enabled ?? true),
    retry: retryUnlessRefused,
  });
}

/**
 * Everything an attendance decision or a list save can move: the event (its
 * counts and `pendingRequestCount`), the lists of events (counts on cards),
 * who is going, the requests and the list's per-e-mail statuses.
 */
export function invalidateAttendance(queryClient: QueryClient, eventId: number): void {
  void queryClient.invalidateQueries({ queryKey: ["v1", "event", eventId] });
  void queryClient.invalidateQueries({ queryKey: ["v1", "events"] });
  void queryClient.invalidateQueries({ queryKey: ["v1", "event-rsvps", eventId] });
  void queryClient.invalidateQueries({ queryKey: ["v1", "event-attendance-requests", eventId] });
  void queryClient.invalidateQueries({ queryKey: eventInviteesKey(eventId) });
  void queryClient.invalidateQueries({ queryKey: eventPeopleInvitesKey(eventId) });
}

/**
 * `PUT /events/{id}/invitees`. The event id is an argument rather than the
 * hook's, because a NEW event's list is saved right after `POST /events`
 * answers with the id.
 */
export function useSaveEventInvitees() {
  const queryClient = useQueryClient();
  return useMutation({
    // `scope`: OSO-1283, the same list on every later date of a series.
    mutationFn: ({ eventId, emails, scope }: { eventId: number; emails: string[]; scope?: "one" | "following" }) =>
      thetaApi.http
        .PUT("/events/{id}/invitees", { params: { path: { id: eventId }, query: scope ? { scope } : {} }, body: { emails } })
        .then(dataOf<SavedInviteeList>),
    onSuccess: (saved, { eventId }) => {
      queryClient.setQueryData<InviteeList>(eventInviteesKey(eventId), {
        invitees: saved.invitees,
        counts: saved.counts,
      });
      invalidateAttendance(queryClient, eventId);
    },
  });
}

/**
 * PEOPLE INVITED BY NAME ("Inviter personer", OSO-2342, Kontakter D10) — the
 * event's organizers only (`can.edit`), on any event. A-Å, not paged. The
 * same invite list as the e-mails underneath, so an attendance decision moves
 * a status here too (`invalidateAttendance`).
 */
export type NamedInviteeList = components["schemas"]["NamedInviteeList"];
export type NamedInvitee = NamedInviteeList["people"][number];
export type InvitePeopleResult = components["schemas"]["InvitePeopleResult"];

export const eventPeopleInvitesKey = (eventId: number) => ["v1", "event-people-invites", eventId] as const;

export function useEventPeopleInvites(eventId: number, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: eventPeopleInvitesKey(eventId),
    queryFn: () =>
      thetaApi.http
        .GET("/events/{id}/people-invites", { params: { path: { id: eventId } } })
        .then(dataOf<NamedInviteeList>),
    enabled: eventId > 0 && (options.enabled ?? true),
    retry: retryUnlessRefused,
  });
}

/**
 * `POST /events/{id}/people-invites`. The answer carries the whole list, so
 * it goes straight into the cache. An invite can approve a pending request
 * (`autoApproved`): the counts, attendees and requests are read again.
 */
export function useInvitePeople(eventId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userIds: EntityId<"user">[]) =>
      thetaApi.http
        .POST("/events/{id}/people-invites", { params: { path: { id: eventId } }, body: { userIds } })
        .then(dataOf<InvitePeopleResult>),
    onSuccess: (result) => {
      queryClient.setQueryData<NamedInviteeList>(eventPeopleInvitesKey(eventId), { people: result.people });
      invalidateAttendance(queryClient, eventId);
      invalidateInvitable(queryClient);
    },
  });
}

/**
 * `DELETE /events/{id}/people-invites/{userId}`: takes a named invite back.
 * Nobody leaves the event by it (an RSVP stays), so only the list changes.
 */
export function useWithdrawPeopleInvite(eventId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: number) =>
      thetaApi.http
        .DELETE("/events/{id}/people-invites/{userId}", { params: { path: { id: eventId, userId } } })
        .then(dataOf<NamedInviteeList>),
    onSuccess: (list) => {
      queryClient.setQueryData<NamedInviteeList>(eventPeopleInvitesKey(eventId), list);
      invalidateInvitable(queryClient);
    },
  });
}

/**
 * The picker's `invitableToEvent` search leaves out whoever is on the list,
 * so a change to the list reads it again: one taken back is offered again.
 */
function invalidateInvitable(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["v1", "recipients"] });
}
