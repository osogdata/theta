import { Redirect, useLocalSearchParams } from "expo-router";

import { ConversationInviteScreen } from "../../../src/dm/ConversationInviteScreen";

/** A group conversation's invite link, `/invitationer/samtale/<token>` on the web (OSO-1713): `?token=`. */
export default function ConversationInvite() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  return token ? <ConversationInviteScreen token={token} /> : <Redirect href="/beskeder" />;
}
