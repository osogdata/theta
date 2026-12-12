import { useLocalSearchParams } from "expo-router";

import { GroupScreen } from "../../../../../src/screens/GroupScreen";

/** The group's own chat, its tab after Opslag (group chat opt-in): where the opt-in notice leads. */
export default function GroupChat() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  return <GroupScreen slug={slug} tab="chat" />;
}
