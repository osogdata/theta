import { defineMessages, klCase } from "../core";

/**
 * OSO-1341: messages between people who share no group — the setting "Hvem kan
 * skrive til dig", the disabled "Send besked" it causes, and the request card
 * that says who a stranger is. One module for the web AND the app
 * (mobile/src imports it), so the two clients say the same thing.
 */
export default defineMessages({
  da: {
    whoCanMessageHeading: "Hvem kan skrive til dig",
    whoCanMessageEveryone: "Alle",
    /** The three levels, most open first (Kontakter R13): `Me.whoCanMessage`. */
    whoCanMessageContactsAndGroups: "Kontakter og folk, jeg deler en gruppe med",
    whoCanMessageContacts: "Kun kontakter",
    whoCanMessageHelp:
      "Den første besked fra en, du ikke har skrevet med før, lander som en anmodning, som du kan acceptere eller afvise, uden at afsenderen får at vide, hvad du vælger. Fra dine kontakter kommer den direkte frem. Vælger du „Kontakter og folk, jeg deler en gruppe med“, kan andre end dine kontakter og folk, du deler en gruppe med, hverken starte en samtale med dig eller finde dig i søgningen. Vælger du „Kun kontakter“, kan andre end dine kontakter ikke starte en samtale med dig. Folk, du deler en gruppe med, kan stadig finde dig og bede om at blive din kontakt. Samtaler, du allerede har, fortsætter som før.",
    /**
     * Under a disabled "Send besked", and on "Ny besked" when that is why it
     * cannot be sent: the level that refused (`UserMessaging.recipientSetting`).
     */
    refusedBySetting: (name: string, level: string | null | undefined) =>
      level === "contacts"
        ? `${name} modtager kun beskeder fra sine kontakter.`
        : `${name} modtager kun beskeder fra sine kontakter og folk i fælles grupper.`,
    // The request card, for a request from somebody you share no group with.
    mitIdVerified: "MitID-verificeret",
    notMitIdVerified: "Ikke MitID-verificeret",
    noGroupsInCommon: "I deler ingen grupper",
    organizerOf: (title: string) => `Arrangør af ${title}`,
    askedToJoin: (title: string) => `Har anmodet om at deltage i ${title}`,
  },
  en: {
    whoCanMessageHeading: "Who can message you",
    whoCanMessageEveryone: "Everyone",
    whoCanMessageContactsAndGroups: "Contacts and people I share a group with",
    whoCanMessageContacts: "Only contacts",
    whoCanMessageHelp:
      "A first message from someone you haven't written with before arrives as a request you can accept or decline, without them being told which you chose. From your contacts it arrives directly. Choose “Contacts and people I share a group with”, and nobody other than your contacts and people you share a group with can start a conversation with you or find you in search. Choose “Only contacts”, and nobody other than your contacts can start a conversation with you. People you share a group with can still find you and ask to be your contact. Conversations you already have carry on as before.",
    refusedBySetting: (name, level) =>
      level === "contacts"
        ? `${name} only takes messages from their contacts.`
        : `${name} only takes messages from their contacts and people in a shared group.`,
    mitIdVerified: "MitID verified",
    notMitIdVerified: "Not MitID verified",
    noGroupsInCommon: "You share no groups",
    organizerOf: (title) => `Organizer of ${title}`,
    askedToJoin: (title) => `Has asked to join ${title}`,
  },
  kl: {
    whoCanMessageHeading: "Kia allaffigisinnaavaatit",
    whoCanMessageEveryone: "Tamarmik",
    // Unreviewed drafts (Kontakter R13), and the help and the refusal still say
    // the two levels from before: all in klPending, so readers get the Danish.
    whoCanMessageContactsAndGroups: "Attavigisakka eqimattamilu peqatigisakka",
    whoCanMessageContacts: "Attavigisakka kisimik",
    whoCanMessageHelp: "Inuup siornatigut allaffigisimanngisappit oqariartuutaa siulleq takkuttarpoq qinnuteqaatitut akuerisinnaasattut itigartissinnaasattulluunniit nassitsisullu takusinnaanngilaa sorlermik toqqaanersutit. Attavigisatinnit toqqaannartumik takkuttarpoq. Taamaattoq „Taamaallaat eqimattami peqatigisakka“ toqqarsimagukku eqimattamillu avitseqatiginngikkussi, takkussinnaanngilaq. „Taamaallaat eqimattami peqatigisakka“ toqqarukku inuit eqimattamik avitseqatiginngisavit ilinnik oqaloqateqarneq aallartissinnaanngilaat ujaasinermiluunniit nassaarisinnaanak.",
    refusedBySetting: (name) => `${klCase(name, "-mi", "-imi")} taamaallaat tiguneqartarput eqimattanut ataatsimoorfiusunut ilaasut oqariartuutaat.`,
    mitIdVerified: "MitID-ikkut uppernarsagaq",
    notMitIdVerified: "MitID-ikkut uppernarsarneqanngitsoq",
    noGroupsInCommon: "Eqimattanik avitseqateqanngilasi",
    organizerOf: (title) => `${klCase(title, "-mik", "-imik")} aaqqissuussisoq`,
    askedToJoin: (title) => `${klCase(title, "-mi", "-imi")} peqataaniarluni qinnuteqarsimavoq`,
  },
  klPending: ["whoCanMessageContactsAndGroups", "whoCanMessageContacts", "whoCanMessageHelp", "refusedBySetting"],
});
