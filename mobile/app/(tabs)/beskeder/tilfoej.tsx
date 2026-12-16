import { Redirect, useLocalSearchParams } from "expo-router";

import { AddParticipantsScreen } from "../../../src/dm/AddParticipantsScreen";

/**
 * `?id=` is the conversation. Native only: on the web this is a dialog in the thread's ⋮ menu.
 * `?link=1` (Ny gruppesamtale, OSO-1713): the conversation was made to be filled by its invite
 * link, so the link is made at once.
 */
export default function AddParticipants() {
  const { id, link } = useLocalSearchParams<{ id: string; link?: string }>();
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? <AddParticipantsScreen id={n} createLink={link === "1"} /> : <Redirect href="/beskeder" />;
}
