import { StyleSheet } from "react-native";
import { useT } from "../i18n";
import m from "../i18n/messages/mitid";
import { Section } from "../ui/List";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";

/**
 * "DRILLER MITID?" NEXT TO THE APP'S MITID BUTTONS, for now.
 *
 * On Android the MitID tab can stay open behind Theta after the member has
 * approved in the MitID app, and they give up (mitid.ts `promptStillOpen`).
 * Until the fix is in a store build, the member is told they can verify in a
 * browser on a computer instead. Remove it with the store build.
 */
export function MitidTroubleSection() {
  const tm = useT(m);
  return <Section title={tm.troubleTitle} footer={tm.troubleBody} />;
}

/** The same in a sheet: under the MitID button (VerificationSheet.tsx). */
export function MitidTroubleText() {
  const tm = useT(m);
  const t = useTheme();
  return (
    <Text selectable style={[styles.text, { color: t.muted }]}>
      <Text style={{ fontWeight: "600", color: t.text }}>{tm.troubleTitle}</Text> {tm.troubleBody}
    </Text>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 15, lineHeight: 21 },
});
