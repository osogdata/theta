import { Image } from "expo-image";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";

import { Text } from "./Text";
import { palette, useTheme } from "./theme";

/** MitID's own blue (next-app/components/MitidButton.tsx): the brand's, not a token. */
export const MITID_BLUE = "#0060e6";

const logo = require("../../assets/mitid-logo.png");

/** The MitID word mark in MitID's blue, `height` high in its own proportions (606×159). */
export function MitidLogo({ height }: { height: number }) {
  // invert-ok: a brand mark drawn in one colour (tintColor), on the white of its own chip in every scheme.
  return <Image source={logo} style={{ height, width: (height * 606) / 159 }} contentFit="contain" tintColor={MITID_BLUE} accessible={false} />;
}

/**
 * THE MITID BUTTON: white, MitID's blue mark, then the words ("Verificér med
 * navn"), the feed's MitID chip grown to a button (ProfileCards.tsx `MitidAsk`).
 * White in dark mode too, like the chip: the brand's mark is drawn for white,
 * so its words and edge are the light scheme's tokens in every scheme.
 * `edge`: "blue" on a blue card, "neutral" elsewhere. `busy`: a spinner over
 * the words (they stay, unseen, so a wrapped label keeps the height);
 * `disabled`: half seen, so it is not mistaken for a press. It only draws:
 * what a press starts is the caller's (VerifyChoice.tsx runs MitID).
 */
export function MitidButton({
  label,
  accessibilityLabel,
  accessibilityHint,
  edge = "neutral",
  busy = false,
  disabled = false,
  onPress,
}: {
  label: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  edge?: "blue" | "neutral";
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const t = useTheme();
  // The light scheme's tokens (in Høj kontrast its own), whatever the phone's scheme: the button is always white.
  const lt = palette(false, t.contrast);
  return (
    <Pressable
      onPress={onPress}
      disabled={busy || disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ busy, disabled: busy || disabled }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: pressed ? lt.surface : lt.field, borderColor: edge === "blue" ? lt.blueBorder : lt.inputBorder },
        disabled && !busy && styles.disabled,
      ]}
    >
      <View style={[styles.content, busy && styles.hidden]}>
        <MitidLogo height={14} />
        <Text style={[styles.label, { color: lt.text }]}>{label}</Text>
      </View>
      {busy && (
        <View style={styles.spinner}>
          <ActivityIndicator color={MITID_BLUE} />
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { justifyContent: "center", minHeight: 48, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8, borderWidth: 1 },
  // When the mark and the words do not fit side by side, the words go under the mark (OSO-1339).
  content: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignContent: "center", justifyContent: "center", columnGap: 10, rowGap: 4 },
  label: { flexShrink: 1, fontSize: 15, fontWeight: "600", textAlign: "center" },
  disabled: { opacity: 0.5 },
  hidden: { opacity: 0 },
  spinner: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
});
