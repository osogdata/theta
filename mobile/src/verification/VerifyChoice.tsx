import { useState } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useT } from "../i18n";
import vn from "../i18n/messages/verifiedName";
import { useShell } from "../shell/Shell";
import { BadgeCheckIcon } from "../ui/icons";
import { EDGE } from "../ui/layout";
import { MitidButton } from "../ui/MitidButton";
import { SHEET_TEXT } from "../ui/SheetRow";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";

/**
 * "MED NAVN" OR "UDEN NAVN": the two ways an unverified person starts MitID,
 * as two cards of equal weight (the web's components/MitidChoice.tsx). Each
 * card shows how a name then looks to others (a made-up one, never the
 * person's own), says what it means, and holds its MitID button, whose hint
 * is that sentence. With the name, the same MitID run also fetches the legal
 * name, and the picker follows (src/settings/mitid.ts `withName`,
 * ConfirmedName.tsx). The same in the verification sheet, on Indstillinger ›
 * Verificering and on Velkommen; `style` places it on a list screen.
 * `onStart`: just before MitID opens (the sheet gets out of the way).
 */
export function VerifyChoice({ onStart, style }: { onStart?: () => void; style?: StyleProp<ViewStyle> }) {
  const tn = useT(vn);
  const t = useTheme();
  const { mitid } = useShell();
  // Which of the two was tapped: its spinner; the other is only disabled while MitID runs.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const start = (withName: boolean) => {
    setChosen(withName);
    onStart?.();
    void mitid.start(undefined, "verify", withName);
  };
  const options = [
    { withName: true, title: tn.withNameTitle, preview: tn.previewWithName, label: tn.withName, a11y: tn.withNameA11y, explain: tn.withNameExplain },
    { withName: false, title: tn.withoutNameTitle, preview: tn.previewWithoutName, label: tn.withoutName, a11y: tn.withoutNameA11y, explain: tn.withoutNameExplain },
  ];
  return (
    <View style={[styles.wrap, style]}>
      <Text style={[styles.body, { color: t.text }]}>{tn.choiceIntro}</Text>
      {options.map((o) => (
        <View
          key={String(o.withName)}
          style={[styles.card, o.withName ? { backgroundColor: t.blueBg, borderColor: t.blueBorder, borderWidth: 2 } : { backgroundColor: t.surface, borderColor: t.inputBorder, borderWidth: 1 }]}
        >
          <View style={styles.head}>
            <Text accessibilityRole="header" style={[styles.title, { color: o.withName ? t.blue : t.text }]}>
              {o.title}
            </Text>
            {/* How a name looks to others: a picture of the difference, which the sentence under it says in words. */}
            <View style={styles.preview} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Text numberOfLines={1} style={[styles.previewName, { color: o.withName ? t.text : t.muted }]}>
                {o.preview}
              </Text>
              {o.withName ? <BadgeCheckIcon size={16} color={t.blue} /> : null}
            </View>
          </View>
          <Text style={[styles.body, { color: t.text }]}>{o.explain}</Text>
          <MitidButton
            label={o.label}
            accessibilityLabel={o.a11y}
            accessibilityHint={o.explain}
            edge={o.withName ? "blue" : "neutral"}
            busy={mitid.busy && chosen === o.withName}
            disabled={mitid.busy}
            onPress={() => start(o.withName)}
          />
        </View>
      ))}
      <Text style={[styles.note, { color: t.muted }]}>{tn.nicknameNote}</Text>
    </View>
  );
}

/** On a list screen (Indstillinger › Verificering, Velkommen): in line with its sections (ui/List's `section`). */
export const LIST_PLACE: ViewStyle = { marginHorizontal: EDGE, marginBottom: 24 };

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  card: { borderRadius: 12, padding: 16, gap: 10 },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12, rowGap: 4 },
  title: { fontSize: 15, fontWeight: "600" },
  preview: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 },
  previewName: { fontSize: 15, fontWeight: "500", flexShrink: 1 },
  body: SHEET_TEXT,
  note: { fontSize: 13, lineHeight: 18 },
});
