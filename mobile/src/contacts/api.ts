import type { components } from "@theta/api-client";

import type { Call } from "../post/api";

type S = components["schemas"];
export type MyContacts = S["MyContacts"];
export type ContactRequest = S["ContactRequest"];
export type ContactRelation = S["ContactRelation"];
export type ContactLink = S["ContactLink"];
export type ContactState = S["ContactState"];

/**
 * KONTAKTER (OSO-2339's routes), spread into `createApi` (src/dm/api.ts).
 * Every answer is the reader's own relation to somebody; nothing here reads
 * anybody else's contacts.
 */
export function contactCalls(call: Call) {
  return {
    /** The whole Kontakter screen but the link: contacts A-Å, requests to you, and "Sendt". */
    myContacts: () => call<MyContacts>({ method: "GET", path: "/me/contacts" }),
    /** Your newest live personal link, made (default message, no groups) if you have none (D3). */
    contactLink: () => call<ContactLink>({ method: "POST", path: "/me/contact-link" }),
    /** "Udskift linket": that link stops, a new one with its label, message and groups takes its place. */
    replaceContactLink: () => call<ContactLink>({ method: "POST", path: "/me/contact-link/replace" }),
    /** "Tilføj som kontakt" (verified only): a request, or their waiting request accepted. */
    requestContact: (userId: number) => call<ContactRelation>({ method: "POST", path: "/me/contact-requests", body: { userId } }),
    acceptContactRequest: (id: number) => call<ContactRelation>({ method: "POST", path: `/me/contact-requests/${id}/accept` }),
    /** Silent: the sender is not told. */
    declineContactRequest: (id: number) => call<null>({ method: "POST", path: `/me/contact-requests/${id}/decline` }),
    /** "Træk tilbage": your own request. */
    withdrawContactRequest: (id: number) => call<null>({ method: "DELETE", path: `/me/contact-requests/${id}` }),
    /** "Fjern som kontakt": for both, told to neither. */
    removeContact: (userId: number) => call<null>({ method: "DELETE", path: `/me/contacts/${userId}` }),
  };
}
