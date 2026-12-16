import { Stack, useLocalSearchParams } from "expo-router";

import { ConversationInfoScreen } from "../../../../../src/dm/ConversationInfoScreen";
import { useGroupChat } from "../../../../../src/group/hooks";
import { useT } from "../../../../../src/i18n";
import m from "../../../../../src/i18n/messages/dm";
import { Loader } from "../../../../../src/ui/Loading";

/**
 * "Om samtalen" for the group's chat, from its Chat tab (group chat opt-in):
 * on the group's own stack, so "Forlad chatten" goes back to the tab — now the
 * preview with "Deltag i chatten" — not to Beskeder. App-only, as Om samtalen.
 */
export default function GroupChatInfo() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const tm = useT(m);
  const { data: chat, isPending } = useGroupChat(slug, true);
  return (
    <>
      <Stack.Screen options={{ title: tm.aboutConversation }} />
      {/* A spinner while it loads; a chat that is gone (deleted, or the read failed) shows nothing. */}
      {chat?.conversationId ? <ConversationInfoScreen id={chat.conversationId} /> : isPending ? <Loader /> : null}
    </>
  );
}
