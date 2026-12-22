import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

import { useAuthMaybe } from "../auth/AuthProvider";
import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import m from "../i18n/messages/contacts";
import { readContactRequestRows } from "../notifications/hooks";
import { profileKey } from "../profile/hooks";
import { useToast } from "../ui/Toast";
import { contactsKey } from "./book";

/** `GET /me/contacts`: the Kontakter screen's lists (the key lives with the contact book, src/contacts/book.ts). */
export { contactsKey };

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
 * server's words (the 200-request cap, "Du har mange ubesvarede anmodninger")
 * or "Det lykkedes ikke"; a refusal for verification has opened its sheet and
 * the toast stays quiet (src/verification/gate.ts). Answered or not, the
 * lists and the profile read again: a request withdrawn meanwhile (404) goes.
 *
 * ANSWERED, ITS NOTIFICATION IS READ, at once (the web's `readRequestRows`):
 * an Accepter or Afvis press, or Tilføj on somebody who asked first, and the
 * server has read the asker's request rows. The bell's lists follow, and the
 * tab badge with a `/me` read.
 */
export function useContactWrite() {
  const tm = useT(m);
  const toast = useToast();
  const qc = useQueryClient();
  const refreshMe = useAuthMaybe()?.refreshMe;
  const changed = useContactsChanged();
  const [busy, setBusy] = useState<string | null>(null);
  const busyNow = useRef(false);
  const run = async <T>(key: string, userId: number, write: () => Promise<T>, done?: (answer: T) => string | null) => {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy(key);
    try {
      const answer = await write();
      if (answersRequest(key, answer)) {
        readContactRequestRows(qc, userId);
        refreshMe?.();
      }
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

/** The press answered a request from the person: Accepter, Afvis, or a Tilføj that made a contact. Not a 404 gone quietly (null). */
function answersRequest(key: string, answer: unknown): boolean {
  if (answer == null) return false;
  return /^(accept|decline)\b/.test(key) || (answer as { data?: { state?: string } | null }).data?.state === "contact";
}
