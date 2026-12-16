import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { ApiError } from "../dm/transport";
import { useT } from "../i18n";
import events from "../i18n/messages/events";
import native from "../i18n/messages/eventForm";
import { LoadFailed } from "../ui/LoadFailed";
import { LoadingScreen } from "../ui/Loading";
import { Text } from "../ui/Text";
import type { EventDoc } from "./api";
import { draftOf, groupIdParam, isSection } from "./formRules";
import { EventForm } from "./EventForm";
import { knownEvent } from "./EventList";

/**
 * OPRET BEGIVENHED (OSO-1268), the web's /begivenheder/opret: `?gruppe=<id>`
 * ticks a group, and the bot's proposal link seeds the fields (`titel`,
 * `beskrivelse`, `sted`, `start`, `slut`), read once. Made, it is replaced by
 * the new event's page.
 */
export function CreateEventScreen() {
  const params = useLocalSearchParams<Record<string, string>>();
  const [seed] = useState(() => ({ draft: draftOf((k) => params[k]), groupId: groupIdParam(params.gruppe) }));
  return <EventForm draft={seed.draft} defaultGroupId={seed.groupId} />;
}

/**
 * ONE PART OF AN EVENT, EDITED (OSO-1268): `?del=info|details|groups`, the
 * web's `/begivenheder/{id}?rediger=<part>`. Seeded once from the event as it
 * is now; Gem sends only that part's changes.
 */
export function EditEventScreen({ id }: { id: number }) {
  const t = useTheme();
  const api = useApi();
  const qc = useQueryClient();
  const tm = useT(events);
  const tn = useT(native);
  const { del } = useLocalSearchParams<{ del?: string }>();
  const section = isSection(del) ? del : "info";
  const known = knownEvent(qc, id);
  const query = useQuery({
    // The event page's own key: what is saved here is what it shows on the way back.
    queryKey: ["event", id],
    queryFn: async () => (await api.event(id)).data as EventDoc,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    ...(known ? { initialData: known.event, initialDataUpdatedAt: known.updatedAt } : {}),
    // ALWAYS read on opening, also when the event page has just read it: the
    // form waits for a read made after it opened (below), and a fresh cache
    // (within `staleTime`) would never start one, so it spun for good.
    refetchOnMount: "always",
  });
  // The form opens on the event as the server has it now, not a list's older
  // copy; it is seeded once (EventForm), and the live event under it is what
  // a save is measured against, as on the web.
  const [ready, setReady] = useState(false);
  if (!ready && query.data && query.isFetchedAfterMount) setReady(true);
  const event = ready ? query.data : undefined;

  // The part's name in the header from the first frame, also while it loads or when it could not.
  const title = <Stack.Screen options={{ title: section === "info" ? tm.editEvent : section === "details" ? tm.editDetails : tm.editGroups }} />;
  if (!event) {
    return (
      <>
        {title}
        {query.isError ? (
          <LoadFailed error={query.error} onRetry={() => query.refetch()} failed={{ title: tm.loadFailed }} background={t.ground} />
        ) : (
          <LoadingScreen label={tm.loadingEvent} />
        )}
      </>
    );
  }
  // The groups are the organizers' (OSO-1228): a co-editor sent to them has nothing to edit.
  // A groupless event has none, and stays without (OSO-1643): who can find it is with its lines ("info").
  if (!event.can.edit || (section === "groups" && (!event.can.manageEditors || event.groupless))) {
    return (
      <View style={[styles.center, { backgroundColor: t.ground }]}>
        {title}
        <Text style={{ color: t.muted, fontSize: 15, textAlign: "center" }}>{tn.cannotEdit}</Text>
      </View>
    );
  }
  return <EventForm editEvent={event} section={section} />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
});
