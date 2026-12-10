import { useState } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import mitidMessages from "../../../next-app/lib/i18n/messages/cMitid";
import { useT } from "../i18n";
import vn from "../i18n/messages/verifiedName";
import { useShell } from "../shell/Shell";
import { BadgeCheckIcon } from "../ui/icons";
import { EDGE } from "../ui/layout";
import { MitidButton } from "../ui/MitidButton";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";

/**
 * "MED NAVN" OR "UDEN NAVN", as the web's components/MitidChoice.tsx and in
 * its words (cMitid.ts): a blue panel with a heading, two radio cards, a line
 * showing how a name then looks to others (a made-up one, never the person's
 * own), one MitID button whose words follow the choice, and the note on other
 * names. With the name is chosen at first. With the name, the same MitID run
 * also fetches the legal name, and the picker follows (src/settings/mitid.ts
 * `withName`, ConfirmedName.tsx). The same in the verification sheet
 * (`compact`: a size smaller heading), on Indstillinger › Verificering and on
 * Velkommen; `style` places it on a list screen. `onStart`: just before MitID
 * opens (the sheet gets out of the way).
 */
export function VerifyChoice({ onStart, compact = false, style }: { onStart?: () => void; compact?: boolean; style?: StyleProp<ViewStyle> }) {
  const tm = useT(mitidMessages);
  const tn = useT(vn);
  const t = useTheme();
  const { mitid } = useShell();
  const [withName, setWithName] = useState(true);
  const start = () => {
    onStart?.();
    void mitid.start(undefined, "verify", withName);
  };
  const options = [
    { value: true, title: tm.withNameTitle, explain: tm.withNameExplain },
    { value: false, title: tm.withoutNameTitle, explain: tm.withoutNameExplain },
  ];
  return (
    <View style={[styles.panel, compact && styles.panelCompact, { backgroundColor: t.highlight }, style]}>
      <View style={styles.head}>
        <BadgeCheckIcon size={24} color={t.blue} />
        <Text accessibilityRole="header" style={[compact ? styles.titleCompact : styles.title, { color: t.text }]}>
          {tm.choiceTitle}
        </Text>
        <Text style={[compact ? styles.introCompact : styles.intro, { color: t.muted }]}>{tm.choiceIntro}</Text>
      </View>
      <View accessibilityRole="radiogroup" style={styles.options}>
        {options.map((o) => {
          const on = withName === o.value;
          return (
            <Pressable
              key={String(o.value)}
              onPress={() => setWithName(o.value)}
              disabled={mitid.busy}
              accessibilityRole="radio"
              accessibilityLabel={o.title}
              accessibilityHint={o.explain}
              accessibilityState={{ checked: on, disabled: mitid.busy }}
              style={({ pressed }) => [
                styles.card,
                { backgroundColor: pressed && !on ? t.surface : t.card },
                on ? { borderWidth: 2, borderColor: t.blueBorder } : { borderWidth: 1, margin: 1, borderColor: t.inputBorder },
              ]}
            >
              {/* Chosen: filled with a white dot; not chosen: an empty ring. So the choice is told by more than colour. */}
              <View style={[styles.radio, on ? { backgroundColor: t.blue, borderColor: t.blue } : { borderColor: t.subtle }]}>
                {on ? <View style={[styles.dot, { backgroundColor: t.card }]} /> : null}
              </View>
              <View style={styles.cardText}>
                <Text style={[styles.cardTitle, { color: t.text }]}>{o.title}</Text>
                <Text style={[styles.cardBody, { color: t.muted }]}>{o.explain}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      {/* How a name looks to others: said again as the choice changes. */}
      <View accessibilityLiveRegion="polite" accessible style={styles.preview}>
        <Text style={[styles.previewLabel, { color: t.muted }]}>{withName ? tm.previewLabel : tm.previewLabelWithoutName}</Text>
        <View style={styles.previewName}>
          <Text style={[styles.previewLabel, styles.bold, { color: t.text }]}>{withName ? tm.previewWithName : tm.previewWithoutName}</Text>
          {withName ? <BadgeCheckIcon size={16} color={t.blue} /> : null}
        </View>
      </View>
      <MitidButton
        label={withName ? tm.verifyWithName : tm.verifyWithoutName}
        accessibilityLabel={withName ? tn.withNameA11y : tn.withoutNameA11y}
        busy={mitid.busy}
        onPress={start}
      />
      <Text style={[styles.note, { color: t.muted }]}>{tm.nicknameNote}</Text>
    </View>
  );
}

/** On a list screen (Indstillinger › Verificering, Velkommen): in line with its sections (ui/List's `section`). */
export const LIST_PLACE: ViewStyle = { marginHorizontal: EDGE, marginBottom: 24 };

const styles = StyleSheet.create({
  panel: { borderRadius: 20, padding: 20, gap: 16 },
  // In the drawer, whose words already sit in from its edges.
  panelCompact: { padding: 16 },
  head: { alignItems: "center", gap: 4 },
  title: { fontSize: 16, lineHeight: 24, fontWeight: "600", textAlign: "center" },
  titleCompact: { fontSize: 14, lineHeight: 20, fontWeight: "600", textAlign: "center" },
  intro: { fontSize: 14, lineHeight: 20, textAlign: "center" },
  introCompact: { fontSize: 13, lineHeight: 18, textAlign: "center" },
  options: { gap: 8 },
  card: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 12 },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  dot: { width: 7, height: 7, borderRadius: 4 },
  cardText: { flex: 1, gap: 2 },
  cardTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  cardBody: { fontSize: 13, lineHeight: 18 },
  preview: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", columnGap: 4, rowGap: 2 },
  previewName: { flexDirection: "row", alignItems: "center", gap: 4 },
  previewLabel: { fontSize: 13, lineHeight: 18 },
  bold: { fontWeight: "600" },
  note: { fontSize: 13, lineHeight: 18, textAlign: "center" },
});
