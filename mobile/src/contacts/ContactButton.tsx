import { StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";

import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import m from "../i18n/messages/contacts";
import type { UserProfile } from "../profile/api";
import { useLook } from "../settings/appearance";
import { useActionSheet } from "../ui/ActionSheet";
import { Button } from "../ui/Button";
import { useConfirm } from "../ui/confirm";
import type { ContactRelation } from "./api";
import { useContactWrite } from "./hooks";

/**
 * THE PROFILE'S CONTACT BUTTON (D12), someone else's profile only, by the
 * server's `contactState` (the reader's own relation): Tilføj som kontakt /
 * Anmodning sendt (its drawer: Træk tilbage) / Accepter anmodning beside Afvis
 * / Kontakt ✓ (its drawer: Fjern som kontakt). Nothing from a server that does
 * not say.
 *
 * Adding is for verified members only: the server refuses anybody else with
 * `identityVerificationRequired`, which opens the verification sheet wherever
 * it is asked (src/verification/gate.ts) and keeps this button's toast quiet.
 */
export function ContactButton({ profile, style }: { profile: UserProfile; style?: StyleProp<ViewStyle> }) {
  const tm = useT(m);
  const api = useApi();
  const sheet = useActionSheet();
  const { confirm } = useConfirm();
  const { busy, run } = useContactWrite();
  // Large text (the phone's × Udseende's past 1.3, as List's LabelValue): Accepter anmodning and Afvis stacked, not broken mid-word.
  const enlarged = useWindowDimensions().fontScale * useLook().scale > 1.3;
  const state = profile.contactState;
  const requestId = profile.contactRequestId ?? null;
  const name = profile.name ?? "";
  // Where the server says no (`can.contact`: an organisation's account, a vouch keeping the two
  // apart) nothing to add or accept, but a contact or a request from before stays, to remove or decline.
  const mayContact = profile.can.contact !== false;
  // Nothing from a server that does not say; and nothing on somebody you have blocked (D7), as on the web.
  if (!state || profile.can.unblock || (state === "none" && !mayContact)) return null;
  // Said and shown on every answer (a toast is read out): a request sent, or theirs accepted by it.
  const said = (a: { data: ContactRelation }) => (a.data.state === "contact" ? tm.nowContact(name) : a.data.state === "outgoing" ? tm.requestSent : null);
  const add = () => void run("add", profile.id, () => api.requestContact(profile.id), said);

  if (state === "none") return <Button variant="secondary" icon="person-add-outline" label={tm.add} busy={busy === "add"} onPress={add} style={[styles.target, style]} />;
  if (state === "outgoing") {
    return (
      <Button
        variant="secondary"
        icon="paper-plane-outline"
        label={tm.requestSent}
        accessibilityHint={tm.requestSentHint}
        busy={busy !== null}
        onPress={() => requestId != null && sheet(undefined, [{ text: tm.withdraw, icon: "close-circle-outline", onPress: () => void run("other", profile.id, () => api.withdrawContactRequest(requestId), () => tm.withdrawn) }])}
        style={[styles.target, style]}
      />
    );
  }
  if (state === "incoming") {
    return (
      <View style={[styles.pair, enlarged && styles.stacked, style]}>
        {/* Their request, answered; without its id, "Tilføj som kontakt" from this side accepts it too (D6). */}
        {mayContact && (
          <Button
            icon="person-add-outline"
            label={tm.acceptRequest}
            busy={busy === "add"}
            disabled={busy === "decline"}
            onPress={() => void run("add", profile.id, () => (requestId != null ? api.acceptContactRequest(requestId) : api.requestContact(profile.id)), said)}
            style={[styles.target, !enlarged && styles.grow]}
          />
        )}
        {requestId != null && (
          <Button
            variant="secondary"
            label={tm.decline}
            accessibilityLabel={tm.declineFor(name)}
            busy={busy === "decline"}
            disabled={busy === "add"}
            onPress={() => void run("decline", profile.id, () => api.declineContactRequest(requestId), () => tm.declined)}
            style={styles.target}
          />
        )}
      </View>
    );
  }
  return (
    <Button
      variant="secondary"
      label={tm.isContact}
      accessibilityLabel={tm.isContactLabel}
      accessibilityHint={tm.isContactHint}
      busy={busy !== null}
      onPress={() =>
        sheet(undefined, [
          {
            text: tm.remove,
            icon: "person-remove-outline",
            destructive: true,
            onPress: () => confirm(tm.removeTitle(name), tm.removeBody, tm.remove, () => void run("other", profile.id, () => api.removeContact(profile.id), () => tm.removed)),
          },
        ])
      }
      style={[styles.target, style]}
    />
  );
}

const styles = StyleSheet.create({
  // 48dp, past the shared Button's 44 (Android's target).
  target: { minHeight: 48 },
  pair: { flexDirection: "row", gap: 8 },
  stacked: { flexDirection: "column" },
  grow: { flex: 1 },
});
