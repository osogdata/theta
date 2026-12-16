"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteGroupOverride,
  getNotificationPreferences,
  setGroupOverride,
  turnOffAllEmails,
  updateNotificationPreferences,
  type GroupNotificationOverride,
  type NotificationPreferences,
  type SetGroupOverrideInput,
  type UpdateNotificationPreferencesInput,
} from "../api/notification-preferences";

export type { NotificationPreferences, GroupNotificationOverride } from "../api/notification-preferences";

export const notificationPreferencesKey = ["v1", "notification-preferences"];

/**
 * ONE document for the whole session, and both surfaces want it eagerly: the
 * settings page renders it, and a group card's Medlem button reads it before
 * anybody clicks, so "Administrer notifikationer" opens with its switches
 * instead of a loading circle that grows (OSO-1818). The staleTime is what
 * makes the second of those affordable — walking between ten groups is one
 * request, not ten.
 */
export function useNotificationPreferences() {
  return useQuery({
    queryKey: notificationPreferencesKey,
    queryFn: getNotificationPreferences,
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * Splice ONE override into the cached document. Both group mutations answer
 * with the override rather than the whole document, so this is what stands in
 * for `useWriteThroughPrefs` above — without it every tap in the group
 * header's popover cost a full refetch and showed the pre-tap state until it
 * landed.
 */
function spliceOverride(
  prefs: NotificationPreferences | undefined,
  groupId: number,
  next: GroupNotificationOverride | null,
): NotificationPreferences | undefined {
  if (!prefs) return prefs;
  const without = prefs.groupOverrides.filter((o) => o.groupId !== groupId);
  return {
    ...prefs,
    groupOverrides: next
      ? [...without, next].sort((a, b) => a.groupId - b.groupId)
      : without,
  };
}

/**
 * Every write on this screen answers with the COMPLETE document, so the cache
 * is written from the response and nothing is refetched. The old pair of
 * `invalidateQueries` calls made two requests per toggle and left a visible
 * flash of the pre-toggle state in between.
 */
export function useWriteThroughPrefs<TArgs, TData = NotificationPreferences>(
  mutationFn: (args: TArgs) => Promise<TData>,
  queryKey: unknown[] = notificationPreferencesKey,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (prefs) => queryClient.setQueryData(queryKey, prefs),
  });
}

export function useUpdateNotificationPreferences() {
  return useWriteThroughPrefs((input: UpdateNotificationPreferencesInput) =>
    updateNotificationPreferences(input),
  );
}

/** "Slå alle emails fra" (OSO-924) — the email switches, the digest and every group's email. */
export function useTurnOffAllEmails() {
  return useWriteThroughPrefs<void>(() => turnOffAllEmails());
}

/**
 * REMEMBER WHAT THE PUT IS. It is a WHOLE-ROW UPSERT: a field this input does
 * not name is CLEARED TO NULL, not left alone. Callers send the complete row
 * — they can, because the document they rendered from carries it.
 */
export function useSetGroupOverride() {
  const queryClient = useQueryClient();
  return useMutation({
    // One at a time, in order: each PUT is a whole row, so a later tap's row
    // must not land before an earlier one's.
    scope: { id: "group-notification-override" },
    mutationFn: ({ ref, input }: { ref: string | number; input: SetGroupOverrideInput }) =>
      setGroupOverride(ref, input),
    onSuccess: (override) =>
      queryClient.setQueryData(notificationPreferencesKey, (prefs?: NotificationPreferences) =>
        spliceOverride(prefs, override.groupId, override),
      ),
  });
}

/** Clears the row: every tri-state back to "follows your settings". */
export function useDeleteGroupOverride() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ref }: { ref: string | number; groupId: number }) =>
      deleteGroupOverride(ref),
    onSuccess: (_result, { groupId }) =>
      queryClient.setQueryData(notificationPreferencesKey, (prefs?: NotificationPreferences) =>
        spliceOverride(prefs, groupId, null),
      ),
  });
}
