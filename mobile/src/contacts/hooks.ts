import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useApi } from "../dm/hooks";
import { profileKey } from "../profile/hooks";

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
