import { StyleSheet, View } from "react-native";

import { useTheme } from "../ui/theme";
import { useT } from "../i18n";
import m from "../i18n/messages/profile";
import verification from "../i18n/messages/verification";
import { Text } from "../ui/Text";
import { Ionicons } from "../ui/icons";

/** "Verificeret person" — the profile's badge, also on an event requester's row (OSO-1340). */
export function MitidBadge() {
  const tm = useT(m);
  return <Badge icon="checkmark" label={tm.verifiedWithMitid} />;
}

/**
 * The badge for however a person is verified (OSO-1577): MitID's where they hold it, else
 * "Verificeret af Theta" (Theta confirmed them in a meeting), with a shield for its mark so the
 * two are told apart at a glance. Nothing for somebody not verified. `thetaVerifiedAt` is
 * optional: a server from before the rule does not send it.
 */
export function VerifiedBadge({ mitIdVerifiedAt, thetaVerifiedAt }: { mitIdVerifiedAt?: string | null; thetaVerifiedAt?: string | null }) {
  const tv = useT(verification);
  if (mitIdVerifiedAt) return <MitidBadge />;
  return thetaVerifiedAt ? <Badge icon="shield-checkmark" label={tv.verifiedByTheta} /> : null;
}

function Badge({ icon, label }: { icon: "checkmark" | "shield-checkmark"; label: string }) {
  const t = useTheme();
  return (
    <View style={[styles.verified, { backgroundColor: t.greenBg }]}>
      <Ionicons name={icon} size={13} color={t.green} />
      <Text style={{ color: t.green, fontSize: 13, fontWeight: "500" }}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  verified: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
});
