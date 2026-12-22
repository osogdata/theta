import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, findNodeHandle, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useT } from "../i18n";
import m from "../i18n/messages/contacts";
import { Button } from "../ui/Button";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { answers, type Answer } from "./answers";
import { useContactWrite, useMyContacts } from "./hooks";

/** A request answered meanwhile (here, on Kontakter, from the other side): nothing to answer, nothing to say. */
const goneQuietly = <T,>(write: Promise<T>) => write.catch((e: unknown) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e)));

/**
 * ACCEPTER / AFVIS ON THE NOTIFICATION (D6): a "{navn} vil gerne være din
 * kontakt" row answers its request in place. Only while Kontakter lists it
 * as waiting on you, so an answered one, or one the list could not tell of,
 * has no buttons (the row still opens the asker's profile). The answer ("I er nu
 * kontakter" / "Afvist") takes the buttons' place, and the screen reader's
 * focus goes to it from the button that went. A request gone meanwhile (404)
 * just goes, without a word.
 */
export function RequestAnswer({ requestId, userId, name, style }: { requestId: number; userId: number; name: string; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const contacts = useMyContacts();
  const { busy, run } = useContactWrite();
  // Kept across a recycled row (./answers), cleared at sign-out.
  const [stored, setStored] = useState<Answer | null>(() => answers.get(requestId) ?? null);
  const said = useRef<View>(null);
  // Only for an answer given in this row now, not one a recycled row comes back with.
  const focusAnswer = useRef(false);
  const answered = (kind: Answer["kind"]) => {
    const a = { kind, at: Date.now() };
    answers.set(requestId, a);
    focusAnswer.current = kind !== "gone";
    setStored(a);
    return null;
  };
  // A stored answer holds only until Kontakter, read after it, says otherwise: "I er nu kontakter" goes once they
  // are no longer a contact, and any answer goes once the request waits again (a resend reuses the pair's id).
  const read = stored != null && contacts.data != null && contacts.dataUpdatedAt > stored.at ? contacts.data : null;
  const overtaken =
    read != null &&
    (read.incoming.some((r) => r.id === requestId) || (stored?.kind === "contact" && !read.contacts.some((c) => c.user.id === userId)));
  const answer = overtaken ? null : (stored?.kind ?? null);
  useEffect(() => {
    if (!answer || !focusAnswer.current) return;
    focusAnswer.current = false;
    const node = findNodeHandle(said.current);
    if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
  }, [answer]);

  if (answer === "gone") return null;
  if (answer) {
    return (
      <View ref={said} accessible accessibilityLiveRegion="polite" style={style}>
        <Text style={[styles.answer, { color: t.text }]}>{answer === "contact" ? tm.nowContacts : tm.declined}</Text>
      </View>
    );
  }
  if (!contacts.data?.incoming.some((r) => r.id === requestId)) return null;
  return (
    <View style={[styles.buttons, style]}>
      <Button
        label={tm.accept}
        accessibilityLabel={tm.acceptFor(name)}
        busy={busy === "accept"}
        disabled={busy === "decline"}
        onPress={() => void run("accept", userId, () => goneQuietly(api.acceptContactRequest(requestId)), (a) => answered(a?.data.state === "contact" ? "contact" : "gone"))}
        style={[styles.tap, { borderColor: t.primary }]}
      />
      <Button
        variant="secondary"
        label={tm.decline}
        accessibilityLabel={tm.declineFor(name)}
        busy={busy === "decline"}
        disabled={busy === "accept"}
        onPress={() => void run("decline", userId, () => goneQuietly(api.declineContactRequest(requestId)), (a) => answered(a ? "declined" : "gone"))}
        style={[styles.tap, { borderColor: t.primary }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Wrapping, so large text puts Afvis under Accepter instead of past the edge.
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  // A finger's 48 (Android's touch target). The brand edge (the web's `border-primary`): Accepter's light
  // fill is the unread row's own lavender, so the edge is what holds 3:1 on either row, in every theme.
  tap: { minHeight: 48 },
  answer: { fontSize: 14, fontWeight: "600" },
});
