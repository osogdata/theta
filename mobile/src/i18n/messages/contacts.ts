import { defineMessages } from "../core";

/**
 * KONTAKTER (OSO-2341, the app's half of OSO-2338): Kontakter on your own
 * profile (src/contacts/ContactsSection.tsx), the profile's contact button and the
 * pickers' "Kontakter". The Danish is the spec's (2026-12-13-kontakter-design).
 * Greenlandic is not reviewed: every key is on `klPending`, `kl` is the
 * English text (check-i18n forbids æøå in `kl`) and shows as Danish.
 */
const da = {
  title: "Kontakter",
  // The page.
  loading: "Indlæser kontakter",
  loadFailed: "Kontakterne kunne ikke indlæses",
  emptyTitle: "Du har ingen kontakter endnu",
  emptyText: "Dine kontakter kan kun ses af dig. Tilføj nogen med Tilføj som kontakt på deres profil, eller del din profil.",
  // Del din profil: the link to your own profile; whoever opens it can press Tilføj som kontakt.
  profileTitle: "Del din profil",
  profileHelp: "Send linket til din profil til dem, du kender. Når de åbner det, kan de trykke Tilføj som kontakt.",
  share: "Del",
  shareHint: "Del linket til din profil",
  copy: "Kopiér",
  copyHint: "Kopiér linket til din profil",
  copied: "Linket er kopieret",
  copyFailed: "Linket kunne ikke kopieres.",
  /** The QR code's name for a screen reader and its file, as the web's: "QR-kode til din profil". */
  qrName: "din profil",
  qrTitle: "QR-kode til din profil",
  qrHelp: "Den, der scanner koden, kommer til din profil.",
  // Requests to you.
  requests: "Anmodninger",
  wantsYou: (name: string) => `${name} vil gerne være din kontakt`,
  accept: "Accepter",
  acceptFor: (name: string) => `Accepter ${name} som kontakt`,
  decline: "Afvis",
  declineFor: (name: string) => `Afvis anmodningen fra ${name}`,
  nowContact: (name: string) => `${name} er nu din kontakt`,
  declined: "Afvist",
  // The answer in a "vil gerne være din kontakt" notification's row.
  nowContacts: "I er nu kontakter",
  // Your contacts.
  yourContacts: "Dine kontakter",
  search: "Søg i dine kontakter",
  noMatch: (q: string) => `Ingen af dine kontakter hedder “${q}”`,
  /** Under the first 20 contacts: the rest, and how many there are in all. */
  showAll: (n: number) => `Vis alle (${n})`,
  moreFor: (name: string) => `Handlinger for ${name}`,
  sendMessage: "Send besked",
  remove: "Fjern som kontakt",
  removeTitle: (name: string) => `Fjern ${name} som kontakt?`,
  removeBody: "I bliver fjernet fra hinandens kontakter. Ingen af jer får besked om det.",
  removed: "Fjernet som kontakt",
  // Your own requests.
  sent: "Sendt",
  withdraw: "Træk tilbage",
  withdrawFor: (name: string) => `Træk anmodningen til ${name} tilbage`,
  withdrawn: "Anmodningen er trukket tilbage",
  failed: "Det lykkedes ikke. Prøv igen.",
  // The profile's button.
  add: "Tilføj som kontakt",
  requestSent: "Anmodning sendt",
  requestSentHint: "Åbner valg for anmodningen",
  acceptRequest: "Accepter anmodning",
  isContact: "Kontakt ✓",
  isContactLabel: "Kontakt",
  isContactHint: "Åbner valg for kontakten",
  // A picker's row and section.
  contactTag: "Kontakt",
};

const en: typeof da = {
  title: "Contacts",
  loading: "Loading contacts",
  loadFailed: "Your contacts could not be loaded",
  emptyTitle: "You have no contacts yet",
  emptyText: "Only you can see your contacts. Add someone with Add as contact on their profile, or share your profile.",
  profileTitle: "Share your profile",
  profileHelp: "Send the link to your profile to people you know. When they open it, they can press Add as contact.",
  share: "Share",
  shareHint: "Share the link to your profile",
  copy: "Copy",
  copyHint: "Copy the link to your profile",
  copied: "Link copied",
  copyFailed: "The link could not be copied.",
  qrName: "your profile",
  qrTitle: "QR code for your profile",
  qrHelp: "Whoever scans the code comes to your profile.",
  requests: "Requests",
  wantsYou: (name) => `${name} would like to be your contact`,
  accept: "Accept",
  acceptFor: (name) => `Accept ${name} as a contact`,
  decline: "Decline",
  declineFor: (name) => `Decline the request from ${name}`,
  nowContact: (name) => `${name} is now your contact`,
  declined: "Declined",
  nowContacts: "You are now contacts",
  yourContacts: "Your contacts",
  search: "Search your contacts",
  noMatch: (q) => `None of your contacts is called “${q}”`,
  showAll: (n) => `Show all (${n})`,
  moreFor: (name) => `Actions for ${name}`,
  sendMessage: "Send message",
  remove: "Remove as contact",
  removeTitle: (name) => `Remove ${name} as a contact?`,
  removeBody: "You are removed from each other's contacts. Neither of you is told.",
  removed: "Removed as contact",
  sent: "Sent",
  withdraw: "Withdraw",
  withdrawFor: (name) => `Withdraw the request to ${name}`,
  withdrawn: "The request has been withdrawn",
  failed: "That did not work. Try again.",
  add: "Add as contact",
  requestSent: "Request sent",
  requestSentHint: "Opens choices for the request",
  acceptRequest: "Accept request",
  isContact: "Contact ✓",
  isContactLabel: "Contact",
  isContactHint: "Opens choices for the contact",
  contactTag: "Contact",
};

export default defineMessages({
  da,
  // Spelled out as a block, not `en,`: scripts/check-i18n.cjs finds the English by its `  en: {` line.
  en: {
    ...en,
  },
  kl: {
    ...en,
  },
  klPending: Object.keys(da) as (keyof typeof da)[],
});
