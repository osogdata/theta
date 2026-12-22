import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "react-native";

import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import m from "../i18n/messages/profile";
import strangerMessages from "../../../next-app/lib/i18n/messages/strangerDms";
import { useShell } from "../shell/Shell";

/**
 * "Send besked" (the web's `useSendMessageById`): into the conversation there
 * is, or a new one. The profile's button, and "Skriv" on an event request's
 * row (OSO-1340). Whether to offer it at all is the caller's `can.message`.
 * `enabled: false` asks nothing ahead of the press (a list of rows would be a
 * request each); the press asks for its own person.
 *
 * ITS OWN MODULE, NOT `./hooks`: it needs the shell, and the shell reaches
 * `./hooks` (through `settings/mitid.ts`), so living there made a require cycle.
 */
export function useMessagePerson(userId: number, name: string, enabled = true, beforeOpen?: () => void) {
  const api = useApi();
  const tm = useT(m);
  const ts = useT(strangerMessages);
  const { openPath } = useShell();
  const messaging = useQuery({ queryKey: ["dm", "messaging", userId], queryFn: async () => (await api.messaging(userId)).data, enabled });
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const info = messaging.data ?? (await api.messaging(userId)).data;
      // A 1:1 needs no shared group since OSO-1341: this refusal is then the
      // person's own setting, turned on after the profile said yes (OSO-1393).
      if (info.conversationId == null && !info.canMessage && info.leftConversationId == null) {
        Alert.alert(info.reason === "recipient_setting" ? ts.refusedBySetting(name, info.recipientSetting) : tm.sharedGroupOnly);
        return;
      }
      // Answered: only now may a sheet that asked (Kontakter) close, or a refusal would be said over what was under it.
      beforeOpen?.();
      // One you LEFT is offered back on "Ny besked", not opened.
      openPath(info.conversationId != null ? `/beskeder/${info.conversationId}` : `/beskeder/ny?til-id=${userId}`);
    } catch {
      Alert.alert(tm.conversationFailed);
    } finally {
      setBusy(false);
    }
  };
  return { go, busy, isRequest: messaging.data?.isRequest === true };
}
