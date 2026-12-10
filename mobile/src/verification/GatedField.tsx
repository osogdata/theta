import { forwardRef, useImperativeHandle } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import m from "../i18n/messages/verification";
import { Image } from "expo-image";
import { Button } from "../ui/Button";

import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { gateBlocks, openVerificationSheet } from "./gate";

// MitID's mark, in its own blue (#0060e6): a brand colour, no theme token (src/screens/ProfileCards.tsx).
const mitidLogo = require("../../assets/mitid-logo.png");

/**
 * WHERE A READ-ONLY ACCOUNT WOULD WRITE (OSO-1577).
 *
 * `GatedCommentField` stands where the post screen's comment box does and
 * looks like it, empty: its press opens the verification sheet, so nothing is
 * typed that cannot be sent. `focus()` (Svar, the card's comment button) does
 * the same.
 *
 * `ReadOnlyReplyBar` stands where a conversation's reply field does. There the
 * field is not imitated: messages keep arriving that cannot be answered, so
 * the bar says why and offers the way out.
 */
export const GatedCommentField = forwardRef<{ focus: () => void }, { placeholder: string; bottomInset: number }>(function GatedCommentField({ placeholder, bottomInset }, ref) {
  const t = useTheme();
  const tm = useT(m);
  useImperativeHandle(ref, () => ({ focus: () => void gateBlocks() }));
  return (
    <View style={[styles.wrap, { backgroundColor: t.bg, borderTopColor: t.border, paddingBottom: bottomInset + 6 }]}>
      <Pressable
        onPress={() => openVerificationSheet()}
        accessibilityRole="button"
        accessibilityLabel={placeholder}
        accessibilityHint={tm.gatedHint}
        style={[styles.pill, { backgroundColor: t.surface, borderColor: t.border }]}
      >
        <Text numberOfLines={1} style={[styles.placeholder, { color: t.subtle }]}>
          {placeholder}
        </Text>
      </Pressable>
    </View>
  );
});

export function ReadOnlyReplyBar({ bottomInset }: { bottomInset: number }) {
  const t = useTheme();
  const tm = useT(m);
  return (
    <View style={[styles.wrap, { backgroundColor: t.bg, borderTopColor: t.border, paddingBottom: bottomInset + 8 }]}>
      {/* OSO-1821: MitID's mark, what answering takes, and the way to the sheet, on the light-blue ground (the web's MitidPrompt). */}
      <View style={[styles.prompt, { backgroundColor: t.highlight }]}>
        <Image source={mitidLogo} style={styles.logo} contentFit="contain" tintColor="#0060e6" accessible={false} />
        <View style={styles.promptText}>
          <Text style={[styles.promptTitle, { color: t.text }]}>{tm.dmReadOnly}</Text>
          <Text style={[styles.promptBody, { color: t.text }]}>{tm.confirmWithMitid}</Text>
        </View>
        <Button label={tm.dmReadOnlyCta} onPress={() => openVerificationSheet()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // The composer's own frame (src/dm/Composer.tsx `wrap`, `pill`, `input`).
  wrap: { paddingHorizontal: 10, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth },
  pill: { borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, minHeight: 38, justifyContent: "center" },
  placeholder: { fontSize: 16 },
  prompt: { borderRadius: 12, padding: 20, gap: 12, marginTop: 2 },
  logo: { height: 10, width: (10 * 606) / 159, marginBottom: -4 },
  promptText: { gap: 4 },
  promptTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  promptBody: { fontSize: 15, lineHeight: 20 },
});
