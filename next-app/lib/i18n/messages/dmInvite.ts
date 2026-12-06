import { defineMessages, klCase } from "../core";

/**
 * A GROUP CONVERSATION'S INVITATION LINK, AND REMOVING SOMEBODY (OSO-1713):
 * the link part of "Tilføj deltagere", "Fjern fra samtalen", the nobody-picked start on Ny
 * besked, the link's own page (`/invitationer/samtale/[token]`), and what
 * verification says about a seat it is keeping. Copy, the QR code and
 * "Prøv igen" are `groupShare`'s words.
 */
export default defineMessages({
  da: {
    // "Tilføj deltagere": the link part, and the heading over the search when both are there
    shareLink: "Del et link",
    shareLinkIntro: "Alle med linket kan komme med i samtalen og læse det, der er skrevet. Også dem, der ikke er på Theta endnu.",
    addPeopleOnTheta: "Tilføj personer på Theta",
    linkLabel: "Link til samtalen",
    joinCount: (n: number) => (n === 1 ? "1 er kommet med via linket." : `${n} er kommet med via linket.`),
    newLink: "Lav nyt link",
    newLinkTitle: "Vil du lave et nyt link?",
    newLinkBody: "Det gamle link og dets QR-kode holder op med at virke. Dem, der allerede er kommet med, bliver i samtalen.",
    newLinkMade: "Der er lavet et nyt link. Det gamle virker ikke længere.",
    goToConversation: "Gå til samtalen",
    // Where no new link can be made (the conversation is full), the old one can still be closed.
    revokeLink: "Slå invitationslinket fra",
    revokeTitle: "Vil du slå invitationslinket fra?",
    revokeBody: "Linket og dets QR-kode holder op med at virke. Dem, der allerede er kommet med, bliver i samtalen.",
    revoked: "Invitationslinket er slået fra.",
    revokeFailed: "Linket kunne ikke slås fra. Prøv igen.",

    // Removing somebody
    removeFromConversation: "Fjern fra samtalen",
    // The visible words first, then who (WCAG 2.5.3).
    removePerson: (name: string) => `Fjern fra samtalen: ${name}`,
    removeTitle: (name: string) => `Vil du fjerne ${name} fra samtalen?`,
    removeBody: (name: string) =>
      `Alle i samtalen kan se, at du har fjernet ${name}. ${name} kan ikke komme tilbage via invitationslinket, men kan blive tilføjet igen.`,
    remove: "Fjern",
    removing: "Fjerner…",
    removeFailed: "Det lykkedes ikke at fjerne personen. Prøv igen.",

    // Ny besked with nobody picked
    newGroupTitle: "Vil du skrive med nogen der ikke er på Theta endnu?",
    newGroupBody: "Start en samtale, og inviter dem med et link eller en QR-kode. Hvis de allerede har en Theta-bruger, deltager de selvfølgelig bare med den. Du kan give samtalen et navn, hvis du vil.",
    newGroupName: "Samtalens navn (valgfrit)",
    linkStartsNewChat: (name: string) =>
      `Et link starter en ny gruppesamtale med dig og ${name}. Din samtale med ${name} forbliver privat.`,
    newGroupCreate: "Opret og inviter",
    newGroupCreating: "Opretter…",
    newGroupFailed: "Samtalen kunne ikke oprettes. Prøv igen.",

    // /invitationer/samtale/[token]
    pageTitle: "Invitation til en gruppesamtale",
    aGroupChat: "en gruppesamtale",
    invitedToChat: (inviter: string | null, chat: string | null) =>
      `${inviter ? `${inviter} har inviteret dig` : "Du er inviteret"} til ${chat ? `gruppesamtalen ${chat}` : "en gruppesamtale"}`,
    peopleIn: (n: number) => (n === 1 ? "1 person er med i samtalen." : `${n} personer er med i samtalen.`),
    join: "Gå med i samtalen",
    opening: "Åbner samtalen…",
    full: "Samtalen er fuld, så du kan ikke komme med lige nu. Skriv til den, der inviterede dig.",
    heldTitle: "Din plads i samtalen er gemt",
    heldBody: "Du kommer med i samtalen, så snart du er verificeret med MitID.",
    signUpIntro: "Ny på Theta? Opret en konto, så kommer du med i samtalen.",
    emailSent: (email: string) =>
      `Vi har sendt en e-mail til ${email}. Følg linket i den for at vælge en adgangskode og komme med i samtalen.`,
    hadAccount: "Havde du allerede en konto, står der i stedet, hvordan du kommer med i samtalen.",
    ogDescription: "Følg linket for at komme med i samtalen på Theta.",

    // Verification: a seat kept until then, and where it led
    heldConversationsIntro: "Du kommer med i disse samtaler, så snart du er verificeret:",
    joinedConversations: "Du er nu med i:",
    withdrawConversation: (chat: string) => `Fortryd, at du vil med i ${chat}`,
    /** `chats`: the names as one list; `n`: how many they are. */
    signupKeptConversations: (chats: string, n: number) =>
      `${chats} venter på dig. Du kommer med i ${n === 1 ? "samtalen" : "samtalerne"}, så snart du er verificeret.`,
  },
  en: {
    shareLink: "Share a link",
    shareLinkIntro: "Anyone with the link can join the conversation and read what has been written. Also people who aren't on Theta yet.",
    addPeopleOnTheta: "Add people on Theta",
    linkLabel: "Link to the conversation",
    joinCount: (n) => (n === 1 ? "1 person has joined through the link." : `${n} people have joined through the link.`),
    newLink: "Make a new link",
    newLinkTitle: "Make a new link?",
    newLinkBody: "The old link and its QR code stop working. Those who have already joined stay in the conversation.",
    newLinkMade: "A new link has been made. The old one no longer works.",
    goToConversation: "Go to the conversation",
    revokeLink: "Turn off the invitation link",
    revokeTitle: "Turn off the invitation link?",
    revokeBody: "The link and its QR code stop working. Those who have already joined stay in the conversation.",
    revoked: "The invitation link is turned off.",
    revokeFailed: "Couldn't turn off the link. Please try again.",

    removeFromConversation: "Remove from the conversation",
    removePerson: (name) => `Remove from the conversation: ${name}`,
    removeTitle: (name) => `Remove ${name} from the conversation?`,
    removeBody: (name) =>
      `Everyone in the conversation can see that you removed ${name}. ${name} cannot come back through the invitation link, but can be added again.`,
    remove: "Remove",
    removing: "Removing…",
    removeFailed: "Couldn't remove the person. Please try again.",

    newGroupTitle: "Want to write with someone who isn't on Theta yet?",
    newGroupBody: "Start a conversation and invite them with a link or a QR code. If they already have a Theta account, they simply join with that. You can give the conversation a name if you like.",
    newGroupName: "The conversation's name (optional)",
    linkStartsNewChat: (name) =>
      `A link starts a new group chat with you and ${name}. Your chat with ${name} stays private.`,
    newGroupCreate: "Create and invite",
    newGroupCreating: "Creating…",
    newGroupFailed: "Couldn't create the conversation. Please try again.",

    pageTitle: "Invitation to a group conversation",
    aGroupChat: "a group conversation",
    invitedToChat: (inviter, chat) =>
      `${inviter ? `${inviter} has invited you` : "You're invited"} to ${chat ? `the group conversation ${chat}` : "a group conversation"}`,
    peopleIn: (n) => (n === 1 ? "1 person is in the conversation." : `${n} people are in the conversation.`),
    join: "Join the conversation",
    opening: "Opening the conversation…",
    full: "The conversation is full, so you can't join right now. Write to the person who invited you.",
    heldTitle: "Your place in the conversation is saved",
    heldBody: "You join the conversation as soon as you're verified with MitID.",
    signUpIntro: "New to Theta? Create an account, and you join the conversation.",
    emailSent: (email) =>
      `We've sent an email to ${email}. Follow the link in it to choose a password and join the conversation.`,
    hadAccount: "If you already had an account, it says how to join the conversation with it instead.",
    ogDescription: "Follow the link to join the conversation on Theta.",

    heldConversationsIntro: "You join these conversations as soon as you're verified:",
    joinedConversations: "You're now in:",
    withdrawConversation: (chat) => `Undo joining ${chat}`,
    signupKeptConversations: (chats, n) =>
      n === 1
        ? `${chats} is waiting for you. You join the conversation as soon as you're verified.`
        : `${chats} are waiting for you. You join the conversations as soon as you're verified.`,
  },
  // Every line is an unreviewed draft (OSO-1713): see `klPending`.
  kl: {
    shareLink: "Linki siammarteruk",
    shareLinkIntro: "Linkimik pigisaqartut tamarmik oqaloqatigiinnermut peqataasinnaapput allassimasullu atuarsinnaallugit. Aamma suli Thetamiinngitsut.",
    addPeopleOnTheta: "Thetami inunnik ilanngussigit",
    linkLabel: "Oqaloqatigiinnermut linki",
    joinCount: (n) => (n === 1 ? "Inuk 1 linki atorlugu peqataalerpoq." : `Inuit ${n} linki atorlugu peqataalerput.`),
    newLink: "Linkimik nutaamik pilersitsigit",
    newLinkTitle: "Linkimik nutaamik pilersitsiniarpit?",
    newLinkBody: "Linki pisoqaq QR-kodialu atorsinnaajunnaassapput. Peqataalereersut oqaloqatigiinnermiiginnassapput.",
    newLinkMade: "Linki nutaaq pilersinneqarpoq. Pisoqaq atorsinnaajunnaarpoq.",
    goToConversation: "Oqaloqatigiinnermut ingerlagit",
    revokeLink: "Qaaqqusissummut linki qamiguk",
    revokeTitle: "Qaaqqusissummut linki qaminniarpiuk?",
    revokeBody: "Linki QR-kodialu atorsinnaajunnaassapput. Peqataalereersut oqaloqatigiinnermiiginnassapput.",
    revoked: "Qaaqqusissummut linki qamippoq.",
    revokeFailed: "Linki qamineqarsinnaanngilaq. Misileeqqigit.",

    removeFromConversation: "Oqaloqatigiinnermit peeruk",
    removePerson: (name) => `Oqaloqatigiinnermit peeruk: ${name}`,
    removeTitle: (name) => `${name} oqaloqatigiinnermit peerniarpiuk?`,
    removeBody: (name) =>
      `Oqaloqatigiinnermi tamarmik takusinnaavaat ${name} peerit. ${name} qaaqqusissummut linki atorlugu uteqqissinnaanngilaq, ilanngunneqaqqissinnaavorli.`,
    remove: "Peeruk",
    removing: "Peerneqarpoq…",
    removeFailed: "Inuk peerneqarsinnaanngilaq. Misileeqqigit.",

    newGroupTitle: "Vil du skrive med nogen der ikke er på Theta endnu?",
    newGroupBody: "Start en samtale, og inviter dem med et link eller en QR-kode. Hvis de allerede har en Theta-bruger, deltager de selvfølgelig bare med den. Du kan give samtalen et navn, hvis du vil.",
    newGroupName: "Oqaloqatigiinnerup aqqa (pinngitsoorani pisariaqanngilaq)",
    linkStartsNewChat: (name) =>
      `Linkip eqimattatut oqaloqatigiinneq nutaaq illit ${name}-lu peqatigalusi aallartippaa. ${name}-mik oqaloqatiginninnerit namminerisamik pigiinnarpat.`,
    newGroupCreate: "Pilersiguk qaaqqusillutillu",
    newGroupCreating: "Pilersinneqarpoq…",
    newGroupFailed: "Oqaloqatigiinneq pilersinneqarsinnaanngilaq. Misileeqqigit.",

    pageTitle: "Eqimattatut oqaloqatigiinnermut qaaqqusissut",
    aGroupChat: "eqimattatut oqaloqatigiinneq",
    invitedToChat: (inviter, chat) =>
      `${inviter ? `${klCase(inviter, "-p", "-ip")} qaaqquaatit` : "Qaaqquneqarputit"}: ${chat ?? "eqimattatut oqaloqatigiinneq"}`,
    peopleIn: (n) => (n === 1 ? "Inuk 1 oqaloqatigiinnermi peqataavoq." : `Inuit ${n} oqaloqatigiinnermi peqataapput.`),
    join: "Oqaloqatigiinnermut peqataagit",
    opening: "Oqaloqatigiinneq ammarneqarpoq…",
    full: "Oqaloqatigiinneq ulikkaarpoq, taamaattumik maanna peqataasinnaanngilatit. Qaaqqusisut allaffigiuk.",
    heldTitle: "Oqaloqatigiinnermi inissat toqqorneqarpoq",
    heldBody: "MitID atorlugu uppernarsarneqariaruit oqaloqatigiinnermut peqataalissaatit.",
    signUpIntro: "Thetami nutaajuit? Konto pilersiguk, taava oqaloqatigiinnermut peqataalissaatit.",
    emailSent: (email) =>
      `E-mail uunga nassiupparput: ${email}. Isissutissamik toqqaaniarlutit oqaloqatigiinnermullu peqataaniarlutit linki tassaniittoq malinnguk.`,
    hadAccount: "Kontoqareersimaguit, taarsiullugu qanoq oqaloqatigiinnermut peqataasinnaanerit allassimavoq.",
    ogDescription: "Thetami oqaloqatigiinnermut peqataaniarlutit linki malinnguk.",

    heldConversationsIntro: "Uppernarsarneqariaruit oqaloqatigiinnernut makkununnga peqataalissaatit:",
    joinedConversations: "Maanna uani peqataavutit:",
    withdrawConversation: (chat) => `Peqqissimigit: ${chat}, peqataarusunnerit`,
    signupKeptConversations: (chats, n) =>
      `${chats}: utaqqineqarputit. Uppernarsarneqariaruit ${n === 1 ? "oqaloqatigiinnermut" : "oqaloqatigiinnernut"} peqataalissaatit.`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "aGroupChat", "addPeopleOnTheta", "shareLink", "shareLinkIntro", "emailSent", "full", "goToConversation", "hadAccount", "heldBody", "heldConversationsIntro",
    "heldTitle", "invitedToChat", "join", "joinCount", "joinedConversations",
    "linkLabel", "linkStartsNewChat", "newGroupBody", "newGroupCreate", "newGroupCreating", "newGroupFailed", "newGroupName",
    "newGroupTitle", "newLink", "newLinkBody", "newLinkMade", "newLinkTitle", "ogDescription", "opening",
    "pageTitle", "peopleIn", "remove", "removeBody", "removeFailed", "removeFromConversation", "removePerson",
    "removeTitle", "removing", "revokeBody", "revokeFailed", "revokeLink", "revokeTitle", "revoked", "signUpIntro", "signupKeptConversations", "withdrawConversation",
  ],
});
