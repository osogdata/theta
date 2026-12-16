import { useQuery } from "@tanstack/react-query";
import { Pressable, StyleSheet, View } from "react-native";

import { firstName, shortTime } from "../../dm/format";
import { useApi } from "../../dm/hooks";
import type { Conversation, Message } from "../../dm/types";
import { useLocale, useT } from "../../i18n";
import common from "../../i18n/messages/common";
import m from "../../i18n/messages/calls";
import { useConfirm } from "../../ui/confirm";
import { Ionicons } from "../../ui/icons";
import { Text } from "../../ui/Text";
import { useTheme } from "../../ui/theme";
import { callItemText, joinedNames } from "./callItemText";
import { useCallActions } from "./useCallActions";
import { useCurrentCall } from "./useCallsBridge";

/**
 * A call's line in the thread (spec §8.1): `[icon] text · HH:mm`, centred, red when the call was not
 * picked up, with its button under it (grey "Ring tilbage"/"Ring igen", green "Deltag"/"Tilbage til
 * opkald"). The 1:1 line itself is tappable too: it asks "Ring op?" and calls with the same media.
 * Without the native module (an old binary after an OTA) it is the line alone: `buttons` is the
 * thread's `callsAvailable(me)`, asked once per thread render.
 */
export function CallItem({ message, conversation, buttons }: { message: Message; conversation: Conversation; buttons: boolean }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const locale = useLocale();
  const api = useApi();
  const { confirm } = useConfirm();
  const current = useCurrentCall();
  const actions = useCallActions(conversation);
  const call = message.call!;

  const people = conversation.participants;
  const viewerId = Number(people.find((p) => p.isSelf)?.user.id ?? 0);
  const nameOf = (userId: number | null) => {
    const u = people.find((p) => Number(p.user.id) === userId)?.user;
    return u ? firstName(u, locale) : "";
  };
  const starterId = call.createdBy === null ? null : Number(call.createdBy);
  // Who has joined a live group call of two or more, read from the call itself (never guessed from the
  // thread's members); until it is read, the starter's line. A new count reads it again.
  const live = call.kind === "group" && call.state !== "ended" && call.participantCount >= 2;
  const detail = useQuery({
    queryKey: ["calls", "detail", call.id, call.participantCount],
    queryFn: async () => (await api.callDetail(call.id as number)).data,
    enabled: live,
    staleTime: 10_000,
  });
  const names = live ? joinedNames(detail.data?.participants, starterId, nameOf, tc.unknown) : [];
  const line = callItemText(call, viewerId, tm, names, nameOf(starterId) || tc.unknown);

  const calling = line.action === "callBack" || line.action === "callAgain";
  // A live call blocks a new one (the header says so); a thread that cannot be called has no button.
  const showButton = buttons && line.action !== null && (calling ? conversation.can.call && current === null : true);
  const label = line.action === "callBack" ? tm.callBack : line.action === "callAgain" ? tm.callAgain : line.action === "join" ? tm.join : tm.returnToCall;
  const run = () => {
    if (line.action === "join" || line.action === "return") return void actions.join(call.id as number);
    confirm(tm.callBackTitle, tm.callBackBody(actions.name), tm.call, () => void actions.start(call.media), false);
  };

  const body = (
    <View style={styles.line}>
      <Ionicons name={call.kind === "group" || call.media === "video" ? "videocam-outline" : "call-outline"} size={15} color={line.emphasis ? t.danger : t.muted} />
      <Text style={[styles.text, { color: line.emphasis ? t.danger : t.muted }]}>
        {line.text} · {shortTime(message.createdAt, locale)}
      </Text>
    </View>
  );
  return (
    <View style={styles.wrap}>
      {showButton && calling ? (
        <Pressable onPress={run} accessibilityRole="button" accessibilityLabel={`${line.text}, ${label}`}>
          {body}
        </Pressable>
      ) : (
        body
      )}
      {showButton && (
        <Pressable
          onPress={run}
          accessibilityRole="button"
          style={[styles.button, { backgroundColor: calling ? t.theirBubble : t.green }]}
        >
          <Text style={[styles.buttonText, { color: calling ? t.theirText : t.onDanger }]}>{label}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", marginVertical: 10, paddingHorizontal: 32, gap: 6 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  text: { fontSize: 13, textAlign: "center" },
  button: { borderRadius: 999, paddingHorizontal: 14, paddingVertical: 6 },
  buttonText: { fontSize: 14, fontWeight: "600" },
});
