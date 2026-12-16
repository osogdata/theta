import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useCallback, useContext } from "react";

import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import ui from "../i18n/messages/ui";
import { stackHref } from "../shell/routes";
import { StackTabContext } from "../shell/WebScreen";
import { useToast } from "../ui/Toast";
import { notificationPrefsKey, type NotificationPreferences } from "./logic";

/** Pushes one of the settings' own screens (`/indstillinger/stille-timer`) on the tab the reader is in. */
export function useSettingsPush(): (route: string) => void {
  const router = useRouter();
  const tab = useContext(StackTabContext);
  return useCallback((route: string) => router.push(stackHref(tab, route) as never), [router, tab]);
}

/** One group's notifications from Indstillinger's list: native only, no web path. */
export const groupNotificationsRoute = (g: { id: number; slug: string; name: string }) =>
  `/indstillinger/gruppe/${encodeURIComponent(g.slug)}?id=${g.id}&navn=${encodeURIComponent(g.name)}`;

/**
 * The whole notification document, on the key the group card's Medlem sheet
 * shares. The card reads it early (GroupHeader) and keeps it 5 minutes, as
 * the web does: the card mounts again on every tab, and each write re-reads it.
 */
export function useNotificationPrefs(opts: { enabled?: boolean; staleTime?: number } = {}) {
  const api = useApi();
  return useQuery({ queryKey: notificationPrefsKey, queryFn: async () => (await api.notificationPreferences()).data, ...opts });
}

/**
 * Every write to the notification document — its fields, a group's override —
 * runs in ONE mutation scope: TanStack runs them one at a time, app-wide, so
 * they land in the order they were made; the last to finish re-reads it.
 */
export const prefsMutation = { mutationKey: ["me", "notificationPreferences", "update"], scope: { id: "notification-prefs" } } as const;

/** A prefs mutation's `onSettled`: still counted as pending here, so 1 is this one — the last. */
export function rereadPrefsIfLast(qc: QueryClient) {
  if (qc.isMutating({ mutationKey: prefsMutation.mutationKey }) === 1) qc.invalidateQueries({ queryKey: notificationPrefsKey });
}

/**
 * Saves part of the notification document the moment it changes (§0.3),
 * shown at once in the cache, in `prefsMutation`'s scope. A failure puts
 * back the fields it wrote — unless a later change has written them since —
 * which is also what snaps a switch back; the last save to finish re-reads
 * the document from the server.
 */
export function useUpdatePrefs(): (patch: Partial<NotificationPreferences>) => void {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tu = useT(ui);
  const { mutate } = useMutation({
    ...prefsMutation,
    mutationFn: async (patch: Partial<NotificationPreferences>) => (await api.updateNotificationPreferences(patch)).data,
    onMutate: (patch) => {
      const before = qc.getQueryData<NotificationPreferences>(notificationPrefsKey);
      qc.setQueryData<NotificationPreferences>(notificationPrefsKey, (p) => (p ? { ...p, ...patch } : p));
      return { before };
    },
    onError: (_e, patch, ctx) => {
      qc.setQueryData<NotificationPreferences>(notificationPrefsKey, (p) => {
        if (!p || !ctx?.before) return p;
        const back: Record<string, unknown> = { ...p };
        for (const k of Object.keys(patch) as (keyof NotificationPreferences)[]) if (p[k] === patch[k]) back[k] = ctx.before[k];
        return back as NotificationPreferences;
      });
      toast(tu.changeNotSaved);
    },
    onSettled: () => rereadPrefsIfLast(qc),
  });
  return mutate;
}
