import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { useT } from "../../i18n";
import m from "../../i18n/messages/calls";
import { Button } from "../../ui/Button";
import { CheckRow, Section } from "../../ui/List";
import { Sheet } from "../../ui/Sheet";
import { SheetTitle } from "../../ui/SheetRow";
import { TextField } from "../../ui/TextField";
import { FEEDBACK_COMMENT_MAX, FEEDBACK_REASONS, feedbackBody, type CallFeedbackReason } from "./feedback";
import { useCallFeedback } from "./useCallFeedback";
import { useCurrentCall } from "./useCallsBridge";

/**
 * "HVORDAN VAR OPKALDET?" (calls telemetry, 1.0.14), mounted once by the shell while signed in. Up
 * after a call that connected and lasted 10 seconds, never over a live call. "Godt" sends at once;
 * "Dårligt" shows the reasons and a comment, then Send. "Ikke nu", a swipe or Back closes it
 * without sending, and that call is not asked about again.
 */
export function CallFeedbackSheet() {
  const { pending, dismiss, send } = useCallFeedback();
  const live = useCurrentCall();
  const open = !!pending && !live;
  return (
    <Sheet open={open} onClose={dismiss} maxHeightRatio={0.85}>
      {/* Keyed by call: a newer call starts from a clean form. */}
      {pending ? <Content key={pending.callId} onSend={send} onDismiss={dismiss} /> : null}
    </Sheet>
  );
}

const REASON_LABEL = { audio: "reasonAudio", video: "reasonVideo", dropped: "reasonDropped", other: "reasonOther" } as const;

function Content({ onSend, onDismiss }: { onSend: ReturnType<typeof useCallFeedback>["send"]; onDismiss: () => void }) {
  const tm = useT(m);
  const [bad, setBad] = useState(false);
  const [reasons, setReasons] = useState<ReadonlySet<CallFeedbackReason>>(new Set());
  const [comment, setComment] = useState("");
  const toggle = (r: CallFeedbackReason) => {
    const next = new Set(reasons);
    if (!next.delete(r)) next.add(r);
    setReasons(next);
  };
  return (
    <ScrollView keyboardShouldPersistTaps="handled">
      <SheetTitle>{tm.feedbackTitle}</SheetTitle>
      {!bad ? (
        <View style={[styles.body, styles.row]}>
          <Button label={tm.feedbackGood} variant="secondary" icon="thumbs-up-outline" onPress={() => onSend(feedbackBody("good"))} style={styles.half} />
          <Button label={tm.feedbackBad} variant="secondary" icon="thumbs-down-outline" onPress={() => setBad(true)} style={styles.half} />
        </View>
      ) : (
        <>
          <Section>
            {FEEDBACK_REASONS.map((r) => (
              <CheckRow key={r} label={tm[REASON_LABEL[r]]} checked={reasons.has(r)} onPress={() => toggle(r)} />
            ))}
          </Section>
          <View style={styles.body}>
            <TextField
              multiline
              value={comment}
              onChangeText={setComment}
              placeholder={tm.feedbackComment}
              accessibilityLabel={tm.feedbackComment}
              maxLength={FEEDBACK_COMMENT_MAX}
            />
            <Button label={tm.feedbackSend} onPress={() => onSend(feedbackBody("bad", reasons, comment))} />
          </View>
        </>
      )}
      <View style={[styles.body, styles.foot]}>
        <Button label={tm.notNow} variant="outline" onPress={onDismiss} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { marginHorizontal: 16, gap: 12 },
  row: { flexDirection: "row" },
  half: { flex: 1 },
  foot: { marginTop: 12, marginBottom: 8 },
});
