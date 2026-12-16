import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import messages from "../i18n/messages/groupless";
import type { UserSummary } from "../post/types";
import { useActionSheet } from "../ui/ActionSheet";
import { Avatar } from "../ui/Avatar";
import { useConfirm } from "../ui/confirm";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { eventsKey } from "./EventList";

type Person = Pick<UserSummary, "id" | "name">;

/** After a removal or its undo: the event (its lists, the removed people), the event lists' counts, and whom @ offers. */
const refresh = (qc: QueryClient, eventId: number) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: ["event", eventId] }),
    qc.invalidateQueries({ queryKey: eventsKey }),
    qc.invalidateQueries({ queryKey: ["comments", "eventPeople", eventId] }),
  ]);

/**
 * "FJERN FRA BEGIVENHEDEN" (OSO-1643, D8): a groupless event's organizers
 * (`can.removeAttendees`) take somebody off it, asked first in the app's
 * drawer. Their answer goes, and they can neither answer again nor read the
 * discussion until it is undone (`RemovedPeople`). The event re-read shows it.
 */
export function useRemoveFromEvent(eventId: number) {
  const api = useApi();
  const qc = useQueryClient();
  const sheet = useActionSheet();
  const { sayFailed } = useConfirm();
  const tm = useT(messages);
  return (user: Person) =>
    sheet(tm.removeConfirm(user.name ?? ""), [
      {
        text: tm.removeFromEvent,
        icon: "person-remove-outline",
        destructive: true,
        onPress: () =>
          void api.setEventRemoval(eventId, user.id, true).then(
            () => refresh(qc, eventId),
            () => sayFailed(tm.removeFailed),
          ),
      },
    ]);
}

/**
 * WHO WAS REMOVED, for the organizers, under the attendee list: each with
 * "Fortryd", which lets them answer again (nothing else comes back: their
 * old answer is gone). Nothing at all while there is nobody.
 */
export function RemovedPeople({ eventId, onOpenProfile }: { eventId: number; onOpenProfile: (userId: number) => void }) {
  const t = useTheme();
  const tm = useT(messages);
  const api = useApi();
  const qc = useQueryClient();
  const { sayFailed } = useConfirm();
  const [busy, setBusy] = useState<number | null>(null);
  const removed = useQuery({
    queryKey: ["event", eventId, "removals"],
    queryFn: async () => (await api.eventRemovals(eventId)).data,
  });
  const rows = removed.data ?? [];
  if (rows.length === 0) return null;

  const undo = async (userId: number) => {
    setBusy(userId);
    try {
      await api.setEventRemoval(eventId, userId, false);
      await refresh(qc, eventId);
    } catch {
      sayFailed(tm.undoFailed);
    }
    setBusy(null);
  };

  return (
    <View style={styles.box}>
      <Text accessibilityRole="header" style={[styles.heading, { color: t.muted }]}>
        {tm.removed}
      </Text>
      {rows.map(({ user }) => (
        <View key={user.id} style={styles.row}>
          <Pressable onPress={() => onOpenProfile(user.id)} accessibilityRole="link" style={styles.person}>
            <Avatar user={user} size={36} />
            <Text numberOfLines={1} style={{ color: t.muted, fontSize: 15, fontWeight: "500", flex: 1 }}>
              {user.name}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void undo(user.id)}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel={tm.undoOf(user.name ?? "")}
            accessibilityState={{ busy: busy === user.id, disabled: busy !== null }}
            style={({ pressed }) => [styles.undo, pressed && { opacity: 0.6 }]}
          >
            {busy === user.id ? <ActivityIndicator color={t.primary} /> : <Text style={{ color: t.primary, fontSize: 15, fontWeight: "600" }}>{tm.undo}</Text>}
          </Pressable>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { marginTop: 12 },
  heading: { fontSize: 13, fontWeight: "600", marginBottom: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  person: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  undo: { minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 8 },
});
