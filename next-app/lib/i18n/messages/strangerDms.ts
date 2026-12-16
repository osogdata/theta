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
    whoCanMessageSharedGroups: "Kun folk jeg deler en gruppe med",
    whoCanMessageHelp:
      "Den første besked fra en, du ikke har skrevet med før, lander som en anmodning, som du kan acceptere eller afvise, uden at afsenderen får at vide, hvad du vælger. Fra dine kontakter kommer den direkte frem, medmindre du har valgt „Kun folk jeg deler en gruppe med“, og I ikke deler en gruppe. Vælger du „Kun folk jeg deler en gruppe med“, kan folk, du ikke deler en gruppe med, hverken starte en samtale med dig eller finde dig i søgningen.",
    /** Under a disabled "Send besked", and on "Ny besked" when that is why it cannot be sent. */
    onlySharedGroups: (name: string) => `${name} modtager kun beskeder fra folk i fælles grupper.`,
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
    whoCanMessageSharedGroups: "Only people I share a group with",
    whoCanMessageHelp:
      "A first message from someone you haven't written with before arrives as a request you can accept or decline, without them being told which you chose. From your contacts it arrives directly, unless you have chosen “Only people I share a group with” and you share no group. Choose “Only people I share a group with”, and people you share no group with can neither start a conversation with you nor find you in search.",
    onlySharedGroups: (name) => `${name} only takes messages from people in a shared group.`,
    mitIdVerified: "MitID verified",
    notMitIdVerified: "Not MitID verified",
    noGroupsInCommon: "You share no groups",
    organizerOf: (title) => `Organizer of ${title}`,
    askedToJoin: (title) => `Has asked to join ${title}`,
  },
  kl: {
    whoCanMessageHeading: "Kia allaffigisinnaavaatit",
    whoCanMessageEveryone: "Tamarmik",
    whoCanMessageSharedGroups: "Taamaallaat eqimattami peqatigisakka",
    whoCanMessageHelp: "Inuup siornatigut allaqatigisimanngisavit oqariartuutaa siulleq qinnuteqaatitut takkuttarpoq. Akuerisinnaavat itigartissinnaavalluunniit, nassiussisorlu sumik toqqaasimanerit nalunaarfigineqassanngilaq. Attavigisatinnit toqqaannartumik takkuttarpoq. Taamaattoq „Taamaallaat eqimattami peqatigisakka“ toqqarsimagukku eqimattamillu avitseqatiginngikkussi, takkussinnaanngilaq. „Taamaallaat eqimattami peqatigisakka“ toqqarukku, inuit eqimattamik avitseqatiginngisavit oqaloqatigiinneq ilinnut aallartissinnaanngilaat ujaasinermilu nassaarisinnaanngilaatsit.",
    onlySharedGroups: (name) => `${klCase(name, "-mi", "-imi")} taamaallaat tiguneqartarput eqimattanut ataatsimoorfiusunut ilaasut oqariartuutaat.`,
    mitIdVerified: "MitID-ikkut uppernarsagaq",
    notMitIdVerified: "MitID-ikkut uppernarsarneqanngitsoq",
    noGroupsInCommon: "Eqimattanik avitseqateqanngilasi",
    organizerOf: (title) => `${klCase(title, "-mik", "-imik")} aaqqissuussisoq`,
    askedToJoin: (title) => `${klCase(title, "-mi", "-imi")} peqataaniarluni qinnuteqarsimavoq`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["whoCanMessageHelp"],
});
