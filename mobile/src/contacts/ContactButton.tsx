import { useState } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import m from "../i18n/messages/contacts";
import type { UserProfile } from "../profile/api";
import { useActionSheet } from "../ui/ActionSheet";
import { Button } from "../ui/Button";
import { useConfirm } from "../ui/confirm";
import { useToast } from "../ui/Toast";
import { useContactsChanged } from "./hooks";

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
  const toast = useToast();
  const sheet = useActionSheet();
  const { confirm } = useConfirm();
  const changed = useContactsChanged();
  const [busy, setBusy] = useState<"add" | "decline" | "other" | null>(null);
  const state = profile.contactState;
  const requestId = profile.contactRequestId ?? null;
  const name = profile.name ?? "";
  if (!state) return null;

  const run = async (which: "add" | "decline" | "other", write: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(which);
    try {
      await write();
      if (done) toast(done);
    } catch {
      toast(tm.failed);
    }
    // Whatever was answered, the profile says where the two stand now.
    await changed(profile.id);
    setBusy(null);
  };
  const add = () => void run("add", () => api.requestContact(profile.id));

  if (state === "none") return <Button variant="secondary" icon="person-add-outline" label={tm.add} busy={busy === "add"} onPress={add} style={style} />;
  if (state === "outgoing") {
    return (
      <Button
        variant="secondary"
        icon="checkmark"
        label={tm.requestSent}
        accessibilityHint={tm.requestSentHint}
        busy={busy !== null}
        onPress={() => requestId != null && sheet(undefined, [{ text: tm.withdraw, icon: "close-circle-outline", onPress: () => void run("other", () => api.withdrawContactRequest(requestId)) }])}
        style={style}
      />
    );
  }
  if (state === "incoming") {
    return (
      <View style={[styles.pair, style]}>
        {/* Their request, answered; without its id, "Tilføj som kontakt" from this side accepts it too (D6). */}
        <Button
          icon="person-add-outline"
          label={tm.acceptRequest}
          busy={busy === "add"}
          disabled={busy === "decline"}
          onPress={() => void run("add", () => (requestId != null ? api.acceptContactRequest(requestId) : api.requestContact(profile.id)), tm.nowContact(name))}
          style={styles.grow}
        />
        {requestId != null && (
          <Button variant="secondary" label={tm.decline} accessibilityLabel={tm.declineFor(name)} busy={busy === "decline"} disabled={busy === "add"} onPress={() => void run("decline", () => api.declineContactRequest(requestId))} />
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
            onPress: () => confirm(tm.removeTitle(name), tm.removeBody, tm.remove, () => void run("other", () => api.removeContact(profile.id), tm.removed)),
          },
        ])
      }
      style={style}
    />
  );
}

const styles = StyleSheet.create({
  pair: { flexDirection: "row", gap: 8 },
  grow: { flex: 1 },
});
