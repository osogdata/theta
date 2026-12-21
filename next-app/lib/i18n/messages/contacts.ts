import { defineMessages } from "../core";

/**
 * KONTAKTER (OSO-2340): the section on your own profile, Del din profil
 * beside Redigér there, the button on a profile and the pickers' "Kontakt"
 * mark. Kopiér and the link's states are `groupShare`'s words.
 */
export default defineMessages({
  da: {
    title: "Kontakter",
    intro: "Dine kontakter kan kun ses af dig. De er de første forslag, når du skriver en ny besked eller inviterer nogen.",
    loadFailed: "Dine kontakter kunne ikke hentes.",
    /** "Log ind for at se dine kontakter." */
    signInToSeeWhat: "dine kontakter",
    actionFailed: "Det lykkedes ikke. Prøv igen.",
    /** The phone's row under "Kontakter" (R10): what is there, the parts that are none left out. */
    summary: (contacts: number, requests: number) =>
      [contacts && (contacts === 1 ? "1 kontakt" : `${contacts} kontakter`), requests && (requests === 1 ? "1 anmodning" : `${requests} anmodninger`)]
        .filter(Boolean)
        .join(", ") || "Ingen kontakter endnu",

    // Del din profil (R3, R8): the button beside Redigér, and its dialog
    shareProfile: "Del din profil",
    /** What the share sheet sends with the link: a mail's subject, a chat's preview. */
    shareTitle: (name: string) => `${name} på Theta`,
    shareProfileIntro: "Send linket til din profil til dem, du kender. Når de åbner det, kan de trykke Tilføj som kontakt.",
    /** The same for an account nobody can add as a contact (an organisation, a vouch-only account). */
    shareProfileIntroPlain: "Send linket til din profil til dem, du kender.",
    profileLinkLabel: "Linket til din profil",
    share: "Del",
    /** The QR code's name for a screen reader and its files: "QR-kode til din profil". */
    qrName: "din profil",
    qrHelp: "Den, der scanner koden, kommer til din profil.",

    // Requests waiting on you
    requests: "Anmodninger",
    wantsToBeContact: (name: string) => `${name} vil gerne være din kontakt`,
    accept: "Accepter",
    decline: "Afvis",
    // The visible word first, then who (WCAG 2.5.3).
    acceptFrom: (name: string) => `Accepter: ${name}`,
    declineFrom: (name: string) => `Afvis: ${name}`,
    accepted: (name: string) => `${name} er nu din kontakt.`,
    declined: "Anmodningen er afvist.",
    /** Answered from a notification, the request already gone (withdrawn, answered elsewhere). */
    requestGone: "Anmodningen findes ikke længere.",

    // Your contacts
    yourContacts: "Dine kontakter",
    search: "Søg i dine kontakter",
    noMatch: "Ingen kontakter passer på søgningen.",
    /** Under the first 20 contacts: the rest, and how many there are in all. */
    showAll: (n: number) => `Vis alle (${n})`,
    contactActions: (name: string) => `Flere valg for ${name}`,
    sendMessage: "Send besked",
    removeContact: "Fjern som kontakt",
    removeTitle: (name: string) => `Vil du fjerne ${name} som kontakt?`,
    removeBody: (name: string) => `I bliver fjernet fra hinandens kontakter. ${name} får ikke besked.`,
    remove: "Fjern",
    removing: "Fjerner…",
    removed: (name: string) => `${name} er ikke længere din kontakt.`,

    // Sent
    sent: "Sendt",
    withdraw: "Træk tilbage",
    withdrawTo: (name: string) => `Træk tilbage: anmodningen til ${name}`,
    withdrawn: "Anmodningen er trukket tilbage.",

    // Nothing yet
    emptyTitle: "Du har ingen kontakter endnu.",
    emptyBody: "Dine kontakter kan kun ses af dig. Tilføj nogen med Tilføj som kontakt på deres profil, eller send dem din profil med del-knappen øverst på siden.",

    // A profile's button
    addContact: "Tilføj som kontakt",
    requestSent: "Anmodning sendt",
    acceptRequest: "Accepter anmodning",
    isContact: "Kontakt",
    /** "Kontakt ✓" read out: the visible word first (WCAG 2.5.3). */
    isContactLabel: "Kontakt, I er kontakter",

    /** Answered from a notification: the request accepted. */
    nowContacts: "I er nu kontakter",

    // A picker's row
    contactMark: "Kontakt",
  },
  en: {
    title: "Contacts",
    intro: "Only you can see your contacts. They are the first suggestions when you write a new message or invite someone.",
    loadFailed: "Your contacts could not be loaded.",
    signInToSeeWhat: "your contacts",
    actionFailed: "That didn't work. Try again.",
    summary: (contacts, requests) =>
      [contacts && (contacts === 1 ? "1 contact" : `${contacts} contacts`), requests && (requests === 1 ? "1 request" : `${requests} requests`)]
        .filter(Boolean)
        .join(", ") || "No contacts yet",

    shareProfile: "Share your profile",
    shareTitle: (name: string) => `${name} on Theta`,
    shareProfileIntro: "Send the link to your profile to people you know. When they open it, they can press Add as contact.",
    shareProfileIntroPlain: "Send the link to your profile to people you know.",
    profileLinkLabel: "The link to your profile",
    share: "Share",
    qrName: "your profile",
    qrHelp: "Whoever scans the code comes to your profile.",

    requests: "Requests",
    wantsToBeContact: (name) => `${name} would like to be your contact`,
    accept: "Accept",
    decline: "Decline",
    acceptFrom: (name) => `Accept: ${name}`,
    declineFrom: (name) => `Decline: ${name}`,
    accepted: (name) => `${name} is now your contact.`,
    declined: "The request has been declined.",
    requestGone: "The request no longer exists.",

    yourContacts: "Your contacts",
    search: "Search your contacts",
    noMatch: "No contacts match your search.",
    showAll: (n) => `Show all (${n})`,
    contactActions: (name) => `More options for ${name}`,
    sendMessage: "Send message",
    removeContact: "Remove as contact",
    removeTitle: (name) => `Remove ${name} as a contact?`,
    removeBody: (name) => `You are removed from each other's contacts. ${name} is not told.`,
    remove: "Remove",
    removing: "Removing…",
    removed: (name) => `${name} is no longer your contact.`,

    sent: "Sent",
    withdraw: "Withdraw",
    withdrawTo: (name) => `Withdraw: the request to ${name}`,
    withdrawn: "The request has been withdrawn.",

    emptyTitle: "You have no contacts yet.",
    emptyBody: "Only you can see your contacts. Add someone with Add as contact on their profile, or send them your profile with the share button at the top of the page.",

    addContact: "Add as contact",
    requestSent: "Request sent",
    acceptRequest: "Accept request",
    isContact: "Contact",
    isContactLabel: "Contact, you are contacts",

    nowContacts: "You are now contacts",

    contactMark: "Contact",
  },
  // Every line is an unreviewed draft (OSO-2340): see `klPending`.
  kl: {
    title: "Attavigisat",
    intro: "Attavigisatit illit kisimi takusinnaavatit. Nalunaarummik nutaamik allannginnerni imaluunniit qaaqqusinerni siullerpaat siunnersuutaasarput.",
    loadFailed: "Attavigisatit aallerneqarsinnaanngillat.",
    signInToSeeWhat: "attavigisatit",
    actionFailed: "Iluatsinngilaq. Misileeqqigit.",
    summary: (contacts, requests) =>
      [contacts && (contacts === 1 ? "attavigisaq 1" : `attavigisat ${contacts}`), requests && (requests === 1 ? "qinnuteqaat 1" : `qinnuteqaatit ${requests}`)]
        .filter(Boolean)
        .join(", ") || "Suli attavigisaqanngilatit",

    shareProfile: "Profilit siammaruk",
    shareTitle: (name) => `${name} Theta-mi`,
    shareProfileIntro: "Profilinnut linki ilisimasannut nassiuguk. Ammaappassuk Attavigisatut ilanngussiguk tooruttarsinnaavaat.",
    shareProfileIntroPlain: "Profilinnut linki ilisimasannut nassiuguk.",
    profileLinkLabel: "Profilinnut linki",
    share: "Siammaruk",
    qrName: "profilit",
    qrHelp: "Kodimik scannerisoq profilinnut pissaaq.",

    requests: "Qinnuteqaatit",
    wantsToBeContact: (name) => `${name} attavigisarineqarusuppoq`,
    accept: "Akueriuk",
    decline: "Itigartiguk",
    acceptFrom: (name) => `Akueriuk: ${name}`,
    declineFrom: (name) => `Itigartiguk: ${name}`,
    accepted: (name) => `${name} maanna attavigisarivat.`,
    declined: "Qinnuteqaat itigartinneqarpoq.",
    requestGone: "Qinnuteqaat atuutinngilaq.",

    yourContacts: "Attavigisatit",
    search: "Attavigisatinni ujarlerit",
    noMatch: "Attavigisat ujarlernermut naleqquttut peqanngillat.",
    showAll: (n) => `Tamaasa takukkit (${n})`,
    contactActions: (name) => `${name} pillugu toqqagassat allat`,
    sendMessage: "Nalunaarut nassiuguk",
    removeContact: "Attavigisatut peeruk",
    removeTitle: (name) => `${name} attavigisatut peerniarpiuk?`,
    removeBody: (name) => `Attavigisaminit peerneqassaasi. ${name} nalunaarfigineqassanngilaq.`,
    remove: "Peeruk",
    removing: "Peerneqarpoq…",
    removed: (name) => `${name} attavigisarijunnaarpat.`,

    sent: "Nassiunneqartut",
    withdraw: "Utertiguk",
    withdrawTo: (name) => `Utertiguk: ${name}-mut qinnuteqaat`,
    withdrawn: "Qinnuteqaat utertinneqarpoq.",

    emptyTitle: "Suli attavigisaqanngilatit.",
    emptyBody: "Attavigisatit illit kisimi takusinnaavatit. Profiliani Attavigisatut ilanngussiguk atorlugu ilanngussigit, imaluunniit qulaani siammaanermut attataasaq atorlugu profilit nassiuguk.",

    addContact: "Attavigisatut ilanngussiguk",
    requestSent: "Qinnuteqaat nassiunneqarpoq",
    acceptRequest: "Qinnuteqaat akueriuk",
    isContact: "Attavigisaq",
    isContactLabel: "Attavigisaq, attavigisariipusi",

    nowContacts: "Maanna attavigisariipusi",

    contactMark: "Attavigisaq",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646). Kontakter (OSO-2340).
  klPending: [
    "title", "intro", "loadFailed", "signInToSeeWhat", "actionFailed", "summary",
    "shareProfile", "shareTitle", "shareProfileIntro", "shareProfileIntroPlain", "profileLinkLabel", "share", "qrName", "qrHelp",
    "requests", "wantsToBeContact", "accept", "decline", "acceptFrom", "declineFrom", "accepted", "declined", "requestGone",
    "yourContacts", "search", "noMatch", "showAll", "contactActions", "sendMessage", "removeContact", "removeTitle", "removeBody",
    "remove", "removing", "removed",
    "sent", "withdraw", "withdrawTo", "withdrawn",
    "emptyTitle", "emptyBody",
    "addContact", "requestSent", "acceptRequest", "isContact", "isContactLabel",
    "nowContacts",
    "contactMark",
  ],
});
