import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useT } from "../../i18n";
import m from "../../i18n/messages/calls";
import { useShell } from "../../shell/Shell";
import { Button } from "../../ui/Button";
import { selectionAsync } from "../../ui/haptics";
import { CARD_INSET } from "../../ui/layout";
import { Text } from "../../ui/Text";
import { TextButton } from "../../ui/TextButton";
import { useTheme } from "../../ui/theme";
import ThetaCalls from "../../../modules/theta-calls";
import { healthCardState, saveSnooze, savedSnooze } from "./callHealth";
import { useCallHealth } from "./useCallHealth";

/**
 * F13, Android: the top of the inbox says why a call would not ring (full-screen notifications or
 * notifications off), with "Slå til" opening the right system page and "Ikke nu" hiding it for three days (A11).
 * Nothing on iOS, in an old binary or with calls off.
 */
export function CallHealthCard() {
  const { me } = useShell();
  const t = useTheme();
  const tm = useT(m);
  const live = useCallHealth(me);
  // undefined until the saved snooze is read: the card does not flash up for someone who hid it.
  const [snoozedAt, setSnoozedAt] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    void savedSnooze().then(setSnoozedAt);
  }, []);
  if (snoozedAt === undefined || !live) return null;
  const state = healthCardState(ThetaCalls, me, snoozedAt, Date.now());
  if (!state.show) return null;
  const fsi = state.problem === "fullScreenIntent";
  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
      <Text style={[styles.title, { color: t.text }]}>{fsi ? tm.healthFsiTitle : tm.healthNotifTitle}</Text>
      <Text style={{ color: t.muted }}>{fsi ? tm.healthFsiBody : tm.healthNotifBody}</Text>
      <View style={styles.actions}>
        <Button
          label={tm.turnOn}
          size="small"
          onPress={() => {
            void selectionAsync();
            ThetaCalls?.openCallSettings?.(state.problem);
          }}
        />
        <TextButton
          label={tm.notNow}
          hitSlop={8}
          onPress={() => {
            void selectionAsync();
            const at = Date.now();
            setSnoozedAt(at);
            void saveSnooze(at);
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: CARD_INSET, marginBottom: 8, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 6 },
  title: { fontSize: 16, fontWeight: "700" },
  actions: { flexDirection: "row", alignItems: "center", gap: 16, marginTop: 6 },
});
