import { forwardRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { Text, TextInput } from "../ui/Text";
import { useTheme } from "../ui/theme";

/** The code's length: the backend's six digits. */
export const CODE_LENGTH = 6;

/**
 * A SIX-DIGIT CODE, AS SIX BOXES — the web's app/login/CodeBoxes.tsx: the code
 * from the mail, and the authenticator app's (two-step's card and setup).
 * ONE real field lies see-through over six drawn boxes: iOS's "from Mail"
 * above the keyboard (oneTimeCode), a paste of the whole code and a screen
 * reader all meet one field that holds the whole code, and Backspace simply
 * deletes. The boxes show its digits and where the next one goes. Only digits
 * are kept: a code pasted with a space still fits.
 */
export const CodeBoxes = forwardRef<TextInput, { value: string; onChangeText: (code: string) => void; onSubmit: () => void; label: string; disabled?: boolean; autoFocus?: boolean }>(
  function CodeBoxes({ value, onChangeText, onSubmit, label, disabled = false, autoFocus = false }, ref) {
    const t = useTheme();
    const [focused, setFocused] = useState(false);
    const next = Math.min(value.length, CODE_LENGTH - 1);
    return (
      <View style={{ opacity: disabled ? 0.5 : 1 }}>
        <View style={styles.row} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {Array.from({ length: CODE_LENGTH }, (_, i) => {
            const here = focused && i === next;
            return (
              <View
                key={i}
                style={[styles.box, { backgroundColor: t.surface, borderColor: here ? t.primary : t.fieldBorder, borderWidth: here ? 2 : 1 }]}
              >
                <Text style={[styles.digit, { color: t.text }]}>{value[i] ?? ""}</Text>
              </View>
            );
          })}
        </View>
        <TextInput
          ref={ref}
          value={value}
          onChangeText={(text) => onChangeText(text.replace(/\D/g, "").slice(0, CODE_LENGTH))}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          returnKeyType="go"
          onSubmitEditing={onSubmit}
          editable={!disabled}
          autoFocus={autoFocus}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          caretHidden
          accessibilityLabel={label}
          // See-through but there: it is what is tapped, typed into and read out.
          style={styles.field}
        />
      </View>
    );
  },
);

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 8 },
  box: { flex: 1, aspectRatio: 1, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  digit: { fontSize: 22, fontWeight: "500" },
  field: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: 0.02, color: "transparent" },
});
