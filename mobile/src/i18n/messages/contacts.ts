import { defineMessages } from "../core";

/**
 * KONTAKTER (OSO-2341, the app's half of OSO-2338): the Kontakter screen
 * (src/contacts/ContactsScreen.tsx), the profile's contact button and the
 * pickers' "Kontakter". The Danish is the spec's (2026-12-13-kontakter-design).
 * Greenlandic is not reviewed: every key is on `klPending`, `kl` is the
 * English text (check-i18n forbids æøå in `kl`) and shows as Danish.
 */
const da = {
  title: "Kontakter",
  // The page.
  loading: "Indlæser kontakter",
  loadFailed: "Kontakterne kunne ikke indlæses",
  emptyTitle: "Ingen kontakter endnu",
  emptyText: "Dine kontakter kan kun ses af dig. Del dit link, så kan den, der åbner det, blive din kontakt.",
  // Your link.
  linkTitle: "Dit link",
  linkHelp: "Den, der åbner dit link, kan blive din kontakt. Er personen allerede på Theta, bliver vedkommende spurgt først. Ellers bliver vedkommende inviteret til at oprette en bruger.",
  linkFailed: "Dit link kunne ikke hentes.",
  share: "Del",
  shareHint: "Del dit link",
  shareTitle: "Bliv min kontakt på Theta",
  copy: "Kopiér",
  copyHint: "Kopiér dit link",
  copied: "Linket er kopieret",
  copyFailed: "Linket kunne ikke kopieres.",
  replace: "Udskift linket",
  replaceTitle: "Udskift linket?",
  replaceBody: "Det gamle link holder op med at virke, også for dem, der allerede har fået det.",
  replaceFailed: "Linket kunne ikke udskiftes. Prøv igen.",
  replaced: "Der er lavet et nyt link",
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
  emptyTitle: "No contacts yet",
  emptyText: "Only you can see your contacts. Share your link, and whoever opens it can become your contact.",
  linkTitle: "Your link",
  linkHelp: "Whoever opens your link can become your contact. Someone already on Theta is asked first; anyone else is invited to create an account.",
  linkFailed: "Your link could not be loaded.",
  share: "Share",
  shareHint: "Share your link",
  shareTitle: "Be my contact on Theta",
  copy: "Copy",
  copyHint: "Copy your link",
  copied: "Link copied",
  copyFailed: "The link could not be copied.",
  replace: "Replace the link",
  replaceTitle: "Replace the link?",
  replaceBody: "The old link stops working, also for those who already have it.",
  replaceFailed: "The link could not be replaced. Try again.",
  replaced: "A new link has been made",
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
