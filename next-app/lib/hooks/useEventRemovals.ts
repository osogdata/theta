"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { dataOf, thetaApi } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";
import { eventPostsPrefix } from "./useEvents";

export type EventRemoval = components["schemas"]["EventRemoval"];

const removalsKey = (eventId: number) => ["v1", "event", eventId, "removals"];

/**
 * OSO-1643 (D8): the people the organizers of a groupless event took off it,
 * newest first. `can.removeAttendees` only; asked when the list is shown.
 */
export function useEventRemovals(eventId: number, enabled: boolean) {
  return useQuery({
    queryKey: removalsKey(eventId),
    queryFn: () =>
      thetaApi.http
        .GET("/events/{id}/removals", { params: { path: { id: eventId } } })
        .then(dataOf<EventRemoval[]>),
    enabled,
    retry: retryUnlessRefused,
  });
}

/**
 * Take a person off the event (`true`) or undo it (`false`). Each is a 204 on
 * a fixed address; their answer goes with a removal, so the event, who is
 * coming and the discussion are read again.
 */
export function useSetEventRemoval(eventId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, removed }: { userId: number; removed: boolean }) => {
      const params = { params: { path: { id: eventId, userId } } };
      return (
        removed
          ? thetaApi.http.PUT("/events/{id}/removals/{userId}", params)
          : thetaApi.http.DELETE("/events/{id}/removals/{userId}", params)
      ).then(dataOf<null>);
    },
    onSuccess: () => {
      // `["v1", "event", id]` covers the removals list beneath it.
      void queryClient.invalidateQueries({ queryKey: ["v1", "event", eventId] });
      void queryClient.invalidateQueries({ queryKey: ["v1", "event-rsvps", eventId] });
      void queryClient.invalidateQueries({ queryKey: [...eventPostsPrefix, eventId] });
      // Who `@` offers, and the going counts in the lists.
      void queryClient.invalidateQueries({ queryKey: ["v1", "event-mention-candidates", eventId] });
      void queryClient.invalidateQueries({ queryKey: ["v1", "events"] });
    },
  });
}
