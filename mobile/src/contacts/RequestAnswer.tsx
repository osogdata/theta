import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, findNodeHandle, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useT } from "../i18n";
import m from "../i18n/messages/contacts";
import { Button } from "../ui/Button";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { useContactWrite, useMyContacts } from "./hooks";

/**
 * The requests answered here while the app runs, by id: a row the list
 * recycles comes back with its answer, and one gone (404) without its buttons.
 * Not kept past a restart: by then Kontakter no longer lists the request, so
 * the row has no buttons, only its sentence.
 */
const answers = new Map<number, "contact" | "declined" | "gone">();

/** A request answered meanwhile (here, on Kontakter, from the other side): nothing to answer, nothing to say. */
const goneQuietly = <T,>(write: Promise<T>) => write.catch((e: unknown) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e)));

/**
 * ACCEPTER / AFVIS ON THE NOTIFICATION (D6): a "{navn} vil gerne være din
 * kontakt" row answers its request in place. Only while Kontakter lists it
 * as waiting on you, so an answered one, or one the list could not tell of,
 * has no buttons (the row still opens Kontakter). The answer ("I er nu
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
  const [answer, setAnswer] = useState(() => answers.get(requestId) ?? null);
  const said = useRef<View>(null);
  // Only for an answer given in this row now, not one a recycled row comes back with.
  const focusAnswer = useRef(false);
  const answered = (a: "contact" | "declined" | "gone") => {
    answers.set(requestId, a);
    focusAnswer.current = a !== "gone";
    setAnswer(a);
    return null;
  };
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
        style={styles.tap}
      />
      <Button
        variant="secondary"
        label={tm.decline}
        accessibilityLabel={tm.declineFor(name)}
        busy={busy === "decline"}
        disabled={busy === "accept"}
        onPress={() => void run("decline", userId, () => goneQuietly(api.declineContactRequest(requestId)), (a) => answered(a ? "declined" : "gone"))}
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
