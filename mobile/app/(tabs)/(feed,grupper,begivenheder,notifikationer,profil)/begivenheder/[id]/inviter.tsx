import { useLocalSearchParams } from "expo-router";

import { EventInvitePeopleScreen } from "../../../../../src/events/EventInvitePeople";

/**
 * Inviter personer (OSO-2342): the app's own route, pushed from the event
 * screen's Deltagere card (EventScreen), as Anmodninger is.
 */
export default function EventInvitePeople() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <EventInvitePeopleScreen id={Number(id)} />;
}
