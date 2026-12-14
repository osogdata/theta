import { useState } from "react";
import { AccessibilityInfo, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useT } from "../i18n";
import m from "../i18n/messages/contacts";
import { Button } from "../ui/Button";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { useContactWrite, useMyContacts } from "./hooks";

/** A request answered meanwhile (here, on Kontakter, from the other side): nothing to answer, nothing to say. */
const goneQuietly = <T,>(write: Promise<T>) => write.catch((e: unknown) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e)));

/**
 * ACCEPTER / AFVIS ON THE NOTIFICATION (D6): a "{navn} vil gerne være din
 * kontakt" row answers its request in place. Only while Kontakter still lists
 * it as waiting on you, so an answered one keeps no buttons; the answer stays
 * in the row ("I er nu kontakter" / "Afvist") and is read out. A request gone
 * meanwhile (404) just goes, without a word.
 */
export function RequestAnswer({ requestId, userId, name, style }: { requestId: number; userId: number; name: string; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const contacts = useMyContacts();
  const { busy, run } = useContactWrite();
  const [answer, setAnswer] = useState<string | null>(null);
  const answered = (text: string | null) => {
    setAnswer(text);
    if (text) AccessibilityInfo.announceForAccessibility(text);
    return null;
  };

  if (answer) {
    return (
      <View style={style}>
        <Text style={[styles.answer, { color: t.text }]}>{answer}</Text>
      </View>
    );
  }
  // Still waiting on you (or the list unreadable: then the buttons, and a 404 says the rest).
  const waiting = contacts.data ? contacts.data.incoming.some((r) => r.id === requestId) : contacts.isError;
  if (!waiting) return null;
  return (
    <View style={[styles.buttons, style]}>
      <Button
        label={tm.accept}
        accessibilityLabel={tm.acceptFor(name)}
        busy={busy === "accept"}
        disabled={busy === "decline"}
        onPress={() => void run("accept", userId, () => goneQuietly(api.acceptContactRequest(requestId)), (a) => answered(a?.data.state === "contact" ? tm.nowContacts : null))}
        style={styles.tap}
      />
      <Button
        variant="secondary"
        label={tm.decline}
        accessibilityLabel={tm.declineFor(name)}
        busy={busy === "decline"}
        disabled={busy === "accept"}
        onPress={() => void run("decline", userId, () => goneQuietly(api.declineContactRequest(requestId)), (a) => answered(a ? tm.declined : null))}
        style={styles.tap}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Wrapping, so large text puts Afvis under Accepter instead of past the edge.
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  // A finger's 48 (Android's touch target).
  tap: { minHeight: 48 },
  answer: { fontSize: 14, fontWeight: "600" },
});
