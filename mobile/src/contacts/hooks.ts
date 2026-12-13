import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import m from "../i18n/messages/contacts";
import { profileKey } from "../profile/hooks";
import { useToast } from "../ui/Toast";

/** `GET /me/contacts`: the Kontakter screen's lists. */
export const contactsKey = ["contacts", "list"] as const;
/** `POST /me/contact-link`: the link Kontakter shows. */
export const contactLinkKey = ["contacts", "link"] as const;

export function useMyContacts() {
  const api = useApi();
  return useQuery({ queryKey: contactsKey, queryFn: async () => (await api.myContacts()).data });
}

/**
 * After any contact write, everything that shows the relation reads again:
 * Kontakter, the person's profile (its button), the pickers (contacts first,
 * `isContact`), and the messaging lookups (a contact's first message is no
 * request, D8).
 */
export function useContactsChanged() {
  const qc = useQueryClient();
  return useCallback(
    (userId?: number) =>
      Promise.all([
        qc.invalidateQueries({ queryKey: contactsKey }),
        userId ? qc.invalidateQueries({ queryKey: profileKey(userId) }) : null,
        qc.invalidateQueries({ queryKey: ["dm", "recipients"] }),
        qc.invalidateQueries({ queryKey: ["dm", "messaging"] }),
      ]),
    [qc],
  );
}

/**
 * ONE CONTACT WRITE AT A TIME, for Kontakter and the profile's button. `key`
 * names the press (`accept:5`) so its button spins and the rest wait; a ref,
 * not the state, holds a second tap in the same frame. A refusal says the
 * server's words (the 50-request cap, "Du har mange ubesvarede anmodninger")
 * or "Det lykkedes ikke"; a refusal for verification has opened its sheet and
 * the toast stays quiet (src/verification/gate.ts). Answered or not, the
 * lists and the profile read again: a request withdrawn meanwhile (404) goes.
 */
export function useContactWrite() {
  const tm = useT(m);
  const toast = useToast();
  const changed = useContactsChanged();
  const [busy, setBusy] = useState<string | null>(null);
  const busyNow = useRef(false);
  const run = async <T>(key: string, userId: number, write: () => Promise<T>, done?: (answer: T) => string | null) => {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy(key);
    try {
      const answer = await write();
      const said = done?.(answer);
      if (said) toast(said);
    } catch (e) {
      toast(serverMessage(e, tm.failed));
    } finally {
      await changed(userId).catch(() => {});
      busyNow.current = false;
      setBusy(null);
    }
  };
  return { busy, run };
}
