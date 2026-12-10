import { Image } from "expo-image";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";

import { Text } from "./Text";

/** MitID's own blue (next-app/components/MitidButton.tsx): the brand's, not a token. */
export const MITID_BLUE = "#0060e6";
/** The white of its words and mark on that blue: 5.2:1. */
const ON_MITID = "#ffffff";

const logo = require("../../assets/mitid-logo.png");

/** The MitID word mark, `height` high in its own proportions (606×159), in MitID's blue or `color`. */
export function MitidLogo({ height, color = MITID_BLUE }: { height: number; color?: string }) {
  // invert-ok: a brand mark drawn in one colour (tintColor), on its own chip or button in every scheme.
  return <Image source={logo} style={{ height, width: (height * 606) / 159 }} contentFit="contain" tintColor={color} accessible={false} />;
}

/**
 * THE MITID BUTTON, as the web's (next-app/components/MitidButton.tsx):
 * MitID's blue, the white mark, then the words ("Verificér med navn"). The
 * same in dark mode: the brand's colours, not the scheme's. `busy`: a spinner
 * over the words (they stay, unseen, so a wrapped label keeps the height);
 * `disabled`: half seen, so it is not mistaken for a press. It only draws:
 * what a press starts is the caller's (VerifyChoice.tsx runs MitID).
 */
export function MitidButton({
  label,
  accessibilityLabel,
  accessibilityHint,
  busy = false,
  disabled = false,
  onPress,
}: {
  label: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={busy || disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ busy, disabled: busy || disabled }}
      style={({ pressed }) => [styles.button, pressed && styles.pressed, disabled && !busy && styles.disabled]}
    >
      <View style={[styles.content, busy && styles.hidden]}>
        <MitidLogo height={12} color={ON_MITID} />
        <Text style={styles.label}>{label}</Text>
      </View>
      {busy && (
        <View style={styles.spinner}>
          <ActivityIndicator color={ON_MITID} />
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // MitID's brand colours, the same in every scheme.
  button: { justifyContent: "center", minHeight: 48, paddingHorizontal: 24, paddingVertical: 8, borderRadius: 4, backgroundColor: MITID_BLUE },
  pressed: { opacity: 0.85 },
  // When the mark and the words do not fit side by side, the words go under the mark (OSO-1339).
  content: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignContent: "center", justifyContent: "center", columnGap: 10, rowGap: 4 },
  label: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "500", textAlign: "center", color: ON_MITID },
  disabled: { opacity: 0.5 },
  hidden: { opacity: 0 },
  spinner: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
});
