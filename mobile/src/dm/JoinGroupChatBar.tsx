import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { Button } from "../ui/Button";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { useT } from "../i18n";
import m from "../i18n/messages/dm";
import { refusalCode } from "../verification/gate";
import { useJoinGroupChat } from "./hooks";
import type { Conversation } from "./types";

/**
 * "DELTAG I CHATTEN" — where the composer stands in a group chat's preview
 * (group chat opt-in; the web's JoinGroupChatBar). An active member of the
 * group who has not joined reads the chat; one press seats them, silently and
 * caught up, and the answer puts the composer here in place
 * (`useJoinGroupChat`). Leaving again is "Forlad chatten" in the chat's bar
 * (`LeaveGroupChatButton`) and under Om samtalen, also one press.
 */
export function JoinGroupChatBar({ conversation, bottomInset }: { conversation: Conversation; bottomInset: number }) {
  const t = useTheme();
  const tm = useT(m);
  const join = useJoinGroupChat();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // One tap, one join: `busy` only disables the button after the next render,
  // and a quick double tap lands both before it.
  const sending = useRef(false);
  const onJoin = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await join(conversation.id);
    } catch (e) {
      // An unverified account (OSO-1577): the transport has opened the
      // verification sheet, which is the whole answer — no "failed" under it.
      if (!refusalCode(e)) setFailed(true);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <View style={[styles.bar, { backgroundColor: t.bg, borderTopColor: t.border, paddingBottom: bottomInset + 8 }]}>
      <View style={styles.row}>
        <Text style={[styles.intro, { color: t.muted }]}>{tm.joinGroupChatIntro}</Text>
        {/* Its words stay while it works (the spinner says so): a shorter label moved the bar. */}
        <Button label={tm.joinGroupChat} size="small" busy={busy} onPress={onJoin} style={styles.join} />
      </View>
      {failed && (
        // Said as it appears, without moving the focus (WCAG 4.1.3).
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.failed, { color: t.danger }]}>
          {tm.joinGroupChatFailed}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // The composer's own frame, as the read-only bar's (src/verification/GatedField.tsx).
  bar: { paddingHorizontal: 10, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, gap: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  intro: { flex: 1, fontSize: 14, lineHeight: 19 },
  // A small button's look, at a finger's 44pt (WCAG 2.5.5).
  join: { minHeight: 44 },
  failed: { fontSize: 13 },
});
