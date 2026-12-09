import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import vn from "../i18n/messages/verifiedName";
import { MitidStartButton } from "../screens/FeedPrompts";
import { useShell } from "../shell/Shell";
import { ButtonRow, Section } from "../ui/List";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";

/**
 * "VERIFICÉR MED NAVN" OR "UDEN NAVN": the two ways an unverified person
 * starts MitID (the web's components/MitidChoice.tsx). Each is a button with
 * its explanation right under it, so a screen reader meets the text after the
 * button. With the name, the same MitID run also fetches the legal name, and
 * the picker follows (src/settings/mitid.ts `withName`, ConfirmedName.tsx).
 *
 * `rows`: two sections of a list screen (Indstillinger › Verificering,
 * Velkommen), the explanation as each one's footer. `brand`: MitID's own blue
 * buttons (FeedPrompts `MitidStartButton`), for the verification sheet.
 * `onStart`: just before MitID opens.
 */
export function VerifyChoice({ variant, onStart }: { variant: "rows" | "brand"; onStart?: () => void }) {
  const tn = useT(vn);
  const t = useTheme();
  const { mitid } = useShell();
  // Which of the two was tapped: its spinner; the other is only disabled while MitID runs.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const options = [
    { withName: true, label: tn.withName, a11y: tn.withNameA11y, explained: tn.withNameExplained, icon: "id-card-outline" as const },
    { withName: false, label: tn.withoutName, a11y: tn.withoutNameA11y, explained: tn.withoutNameExplained, icon: "finger-print-outline" as const },
  ];

  if (variant === "brand") {
    return (
      <View style={styles.brand}>
        {options.map((o) => (
          <View key={String(o.withName)} style={styles.option}>
            <MitidStartButton
              withName={o.withName}
              label={o.label}
              accessibilityLabel={o.a11y}
              busy={mitid.busy && chosen === o.withName}
              onStart={() => {
                setChosen(o.withName);
                onStart?.();
              }}
            />
            <Text style={[styles.explained, { color: t.muted }]}>{o.explained}</Text>
          </View>
        ))}
      </View>
    );
  }

  return (
    <>
      {options.map((o) => (
        <Section key={String(o.withName)} footer={o.explained}>
          <ButtonRow
            label={o.label}
            icon={o.icon}
            busy={mitid.busy && chosen === o.withName}
            disabled={mitid.busy}
            onPress={() => {
              setChosen(o.withName);
              onStart?.();
              void mitid.start(undefined, "verify", o.withName);
            }}
          />
        </Section>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  brand: { gap: 16 },
  option: { gap: 6 },
  explained: { fontSize: 14, lineHeight: 20 },
});
