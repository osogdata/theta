import { useEffect, useState } from "react";
import { AccessibilityInfo, Alert, Linking, StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import m from "../i18n/messages/thetaNews";
import { PostCard, type PostCardProps } from "../post/PostCard";
import type { CardPost } from "../post/types";
import { Button } from "../ui/Button";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { useToast } from "../ui/Toast";
import ui from "../i18n/messages/ui";
import settingsNotifications from "../i18n/messages/settingsNotifications";
import { useMarkThetaNewsSeen, useTurnPushOn, useUpdateThetaNewsSettings } from "./hooks";

type Actions = Omit<PostCardProps, "post" | "variant" | "showGroup" | "highlightUnread" | "showPinned" | "active" | "baselineReady" | "memory">;

/**
 * THE NEWEST "NYHEDER FRA THETA" POST AT THE TOP OF THE FEED (OSO-2326, D8),
 * above everything, its "Nyheder fra Theta" tab where a group post has its
 * group's. A second on screen is seen (`POST /theta-news/seen`): the server
 * stops sending it, and it goes with the feed's next read, not under the
 * reader's eyes. `askPush`: the push question under it (D10), until answered.
 */
export function ThetaNewsFeedCard({ post, askPush, active, actions }: { post: CardPost; askPush: boolean; active: boolean; actions: Actions }) {
  const t = useTheme();
  const markSeen = useMarkThetaNewsSeen();
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => markSeen(post.id), 1000);
    return () => clearTimeout(timer);
  }, [active, markSeen, post.id]);
  return (
    <View style={[styles.wrap, { backgroundColor: t.ground }]}>
      <PostCard post={post} showGroup active={active} {...actions} />
      {askPush && <PushQuestion />}
    </View>
  );
}

/**
 * "Få en notifikation, når vi skriver nyt? [Ja tak] [Nej tak]": either answer
 * is kept for good, and the switches stay where they are (D10, D12). Ja tak
 * asks for the phone's permission first where it is needed. A box of its own
 * under the card, not inside it: the feed's card is one element to a screen
 * reader, and these are two buttons. Ja tak on a phone that will not show
 * the push (refused now, or for good before) is still the member's yes, so
 * the bell rows come, but it says so, with the way to the phone's settings.
 */
function PushQuestion() {
  const t = useTheme();
  const tm = useT(m);
  const tu = useT(ui);
  const ts = useT(settingsNotifications);
  const toast = useToast();
  const update = useUpdateThetaNewsSettings();
  const turnOn = useTurnPushOn();
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const answer = async (yes: boolean) => {
    if (busy) return;
    setBusy(yes ? "yes" : "no");
    try {
      const blocked = yes ? (await turnOn()).blocked : (await update({ push: false }), false);
      if (blocked) {
        Alert.alert(tm.pushOn, tm.pushBlocked, [
          { text: tm.ok, style: "cancel" },
          { text: ts.openSettings, onPress: () => void Linking.openSettings() },
        ]);
      } else {
        // The row is gone: what it did is said, or a screen reader hears nothing.
        AccessibilityInfo.announceForAccessibility(yes ? tm.pushOn : tm.pushOff);
      }
    } catch {
      toast(tu.changeNotSaved);
    }
    setBusy(null);
  };
  return (
    <View style={[styles.question, { backgroundColor: t.card, borderColor: t.feedEdge }]}>
      <Text style={[styles.questionText, { color: t.text }]}>{tm.pushQuestion}</Text>
      <View style={styles.buttons}>
        <Button label={tm.yes} onPress={() => void answer(true)} busy={busy === "yes"} disabled={busy === "no"} style={styles.button} />
        <Button label={tm.no} variant="secondary" onPress={() => void answer(false)} busy={busy === "no"} disabled={busy === "yes"} style={styles.button} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingTop: 8 },
  question: { marginHorizontal: CARD_INSET, marginTop: 6, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: GUTTER, paddingVertical: 12, gap: 10 },
  questionText: { fontSize: 15, fontWeight: "500" },
  buttons: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  button: { flexGrow: 1 },
});
