import { defineMessages } from "../core";

/**
 * KONTAKTER (OSO-2340): the page under the profile menu, the button on a
 * profile, the block on a personal link's page and the pickers' "Kontakt"
 * mark. Copy, Del and the link's states are `groupShare`'s words; QR-kode is
 * `cQr`'s.
 */
export default defineMessages({
  da: {
    title: "Kontakter",
    intro: "Dine kontakter kan kun ses af dig. De er de første forslag, når du skriver en ny besked eller inviterer nogen.",
    loadFailed: "Dine kontakter kunne ikke hentes.",
    /** "Log ind for at se dine kontakter." */
    signInToSeeWhat: "dine kontakter",
    actionFailed: "Det lykkedes ikke. Prøv igen.",

    // Your link
    yourLink: "Dit personlige link",
    linkIntro: "Den, der bruger dit link, kan blive din kontakt. Er de allerede på Theta, bliver de spurgt først. Er de ikke, bliver de inviteret til at oprette en konto.",
    linkLabel: "Dit personlige link",
    share: "Del",
    /** The QR code's name for a screen reader and its files: "QR-kode til dit personlige link". */
    qrName: "dit personlige link",
    replaceLink: "Udskift linket",
    replaceTitle: "Vil du udskifte linket?",
    replaceBody: "Det gamle link og dets QR-kode holder op med at virke. Dem, der allerede er dine kontakter, forbliver det.",
    replaced: "Der er lavet et nyt link. Det gamle virker ikke længere.",
    replaceFailed: "Linket kunne ikke udskiftes. Prøv igen.",
    moreLinks: "Vil du lave flere links med en hilsen eller grupper?",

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
    emptyTitle: "Du har ingen kontakter endnu",

    // A profile's button
    addContact: "Tilføj som kontakt",
    requestSent: "Anmodning sendt",
    acceptRequest: "Accepter anmodning",
    isContact: "Kontakt",
    /** "Kontakt ✓" read out: the visible word first (WCAG 2.5.3). */
    isContactLabel: "Kontakt, I er kontakter",

    // A personal link's page. Not "allerede": a brand-new account made through the link is one too.
    alreadyContacts: "I er kontakter",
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

    yourLink: "Your personal link",
    linkIntro: "Whoever uses your link can become your contact. If they are already on Theta, they are asked first. If not, they are invited to create an account.",
    linkLabel: "Your personal link",
    share: "Share",
    qrName: "your personal link",
    replaceLink: "Replace the link",
    replaceTitle: "Replace the link?",
    replaceBody: "The old link and its QR code stop working. People who are already your contacts stay your contacts.",
    replaced: "A new link has been made. The old one no longer works.",
    replaceFailed: "The link could not be replaced. Try again.",
    moreLinks: "Want to make more links with a greeting or groups?",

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

    emptyTitle: "You have no contacts yet",

    addContact: "Add as contact",
    requestSent: "Request sent",
    acceptRequest: "Accept request",
    isContact: "Contact",
    isContactLabel: "Contact, you are contacts",

    alreadyContacts: "You are contacts",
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

    yourLink: "Linkit nammineq atugassat",
    linkIntro: "Linkit atortoq attavigisarilersinnaavat. Theta-mi atuisuugaluarpata siullermik apeqqutigineqassapput. Atuisuunngippata kontomik pilersitsinissamut qaaqqusaassapput.",
    linkLabel: "Linkit nammineq atugassat",
    share: "Siammaruk",
    qrName: "linkit nammineq atugassat",
    replaceLink: "Linki taarseruk",
    replaceTitle: "Linki taarserniarpiuk?",
    replaceBody: "Linki pisoqaq QR-kodialu atorsinnaajunnaassapput. Attavigisatit attavigisariinnassavatit.",
    replaced: "Linki nutaaq pilersinneqarpoq. Pisoqaq atorsinnaajunnaarpoq.",
    replaceFailed: "Linki taarserneqarsinnaanngilaq. Misileeqqigit.",
    moreLinks: "Linkinik amerlanerusunik inuulluaqqusissutilinnik eqimattalinnilluunniit pilersitserusuppit?",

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

    emptyTitle: "Suli attavigisaqanngilatit",

    addContact: "Attavigisatut ilanngussiguk",
    requestSent: "Qinnuteqaat nassiunneqarpoq",
    acceptRequest: "Qinnuteqaat akueriuk",
    isContact: "Attavigisaq",
    isContactLabel: "Attavigisaq, attavigisariipusi",

    alreadyContacts: "Attavigisariipusi",
    nowContacts: "Maanna attavigisariipusi",

    contactMark: "Attavigisaq",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646). Kontakter (OSO-2340).
  klPending: [
    "title", "intro", "loadFailed", "signInToSeeWhat", "actionFailed",
    "yourLink", "linkIntro", "linkLabel", "share", "qrName", "replaceLink", "replaceTitle", "replaceBody", "replaced", "replaceFailed", "moreLinks",
    "requests", "wantsToBeContact", "accept", "decline", "acceptFrom", "declineFrom", "accepted", "declined", "requestGone",
    "yourContacts", "search", "noMatch", "contactActions", "sendMessage", "removeContact", "removeTitle", "removeBody",
    "remove", "removing", "removed",
    "sent", "withdraw", "withdrawTo", "withdrawn",
    "emptyTitle",
    "addContact", "requestSent", "acceptRequest", "isContact", "isContactLabel",
    "alreadyContacts", "nowContacts",
    "contactMark",
  ],
});
