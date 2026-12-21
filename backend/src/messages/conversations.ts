import { defineMessages, klCase } from "../lib/i18n.ts";

/** "Anna", "Anna og Bo", "Anna, Bo og Cecilie" — the web's `joinList`. */
function join(names: string[], and: string): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
}

/**
 * Direct messages: conversations, messages and DM reports. The web's
 * `ReportDialog.tsx` / `ConversationMenu.tsx` show these sentences verbatim.
 */
export default defineMessages({
  da: {
    noSharedGroup: "Du kan kun sende beskeder til personer, du deler en gruppe med",
    /** "Hvem kan skrive til dig": Kontakter og folk, jeg deler en gruppe med (Kontakter R13). */
    recipientSharedGroupsOnly: "Personen modtager kun beskeder fra sine kontakter og folk i fælles grupper",
    /** "Hvem kan skrive til dig": Kun kontakter (Kontakter R13). */
    recipientContactsOnly: "Personen modtager kun beskeder fra sine kontakter",
    /** OSO-1576: several recipients, the 1:1's refusals with the people named. */
    recipientsSharedGroupsOnly: (names: string[]) =>
      `${join(names, "og")} modtager kun beskeder fra sine kontakter og folk i fælles grupper`,
    recipientsContactsOnly: (names: string[]) => `${join(names, "og")} modtager kun beskeder fra sine kontakter`,
    noSharedGroupWith: (names: string[]) =>
      `Du kan kun skrive til ${join(names, "og")}, hvis I deler en gruppe`,
    tooManyParticipants: (max: number) => `Du kan højst have ${max} deltagere i en samtale`,
    noRecipient: "Vælg mindst én modtager",
    noPostParticipants: "Der er ingen andre i opslaget, du kan skrive til",
    acceptBeforeAdding: "Accepter samtalen, før du tilføjer deltagere",
    oneToOneStartsGroup: "Der kan ikke tilføjes flere til en samtale mellem to. Start en gruppe i stedet.",
    onlyGroupsNamed: "Kun samtaler med flere deltagere kan få et navn",
    notAGroupChat: "Du kan kun deltage i en gruppes chat.",
    selfCannotBeLeft: "Dine noter til dig selv kan ikke forlades.",
    /** OSO-1713: the invite link and "Fjern fra samtalen". */
    inviteLinkOnlyGroups: "Kun gruppesamtaler kan have et invitationslink",
    inviteLinkNotAllowed: "Du kan ikke lave et invitationslink til denne samtale",
    cannotRemoveHere: "Du kan ikke fjerne deltagere fra denne samtale",
    cannotRemoveSelf: "Du kan ikke fjerne dig selv. Forlad samtalen i stedet.",
    unnamedGroupConversation: "en gruppesamtale",
    silentGroupNeedsMessage: (names: string) =>
      `Du har ikke skrevet med ${names} før. Skriv en første besked for at starte samtalen.`,
    reportNoTarget: "Vælg hvem du vil anmelde",
    reportSelf: "Du kan ikke anmelde dig selv",
    reportDuplicate: "Du har allerede anmeldt denne person i denne samtale",
    reportUnsharedGroup: "Du deler ikke den gruppe med denne person",
    reportChooseGroup: "Vælg en af de grupper, I deler",
    reportIllegalNoGroup: "En anmeldelse af ulovligt indhold går til Theta, ikke til en gruppe",
    reportIllegalOtherNeedsText: "Skriv kort, hvad der er ulovligt, når du vælger Andet ulovligt",
    reportNoEvidence: "Du kan kun anmelde nogen, der har skrevet i samtalen",
    oneCursor: "Brug kun én af ?cursor=, ?before= eller ?after=.",
    /** OSO-815: the message search needs two characters. */
    searchTooShort: "Skriv mindst to tegn for at søge.",
    attachmentNotHere:
      "Filen findes ikke, tilhører en anden bruger eller blev uploadet et andet sted.",
    noBody: "Skriv en besked",
    bodyTooLong: (n: number) => `Beskeden kan højst være ${n.toLocaleString("da-DK")} tegn.`,
    cannotMarkUnread: "Den besked kan ikke markeres som ulæst.",
    deleteOwnOnly: "Du kan kun slette dine egne beskeder.",
    editOwnOnly: "Du kan kun redigere dine egne beskeder.",
    notSentYet: "Beskeden er ikke sendt endnu. Slet den, og send igen.",
    emojiNotShared: "Denne emoji er ikke tilgængelig i jeres fælles grupper",
    reportAlreadyResolved: "Anmeldelsen er allerede behandlet.",
    onlyAdminsHandleReports: "Kun gruppens administratorer kan behandle anmeldelser.",
    conversationsPerDay: (n: number) =>
      `Du kan højst starte ${n} samtaler i døgnet. Prøv igen senere.`,
    reportsPerDay: (n: number) =>
      `Du kan højst sende ${n} anmeldelser i døgnet. Prøv igen senere.`,
    /**
     * A post's card in the group chat (OSO-1610), in words: what a client
     * from before the card shows in the thread, and the inbox row's line.
     * No author on the thread's line, ever: the post may be anonymous.
     */
    postCardFallback: (group: string) => `Nyt opslag i ${group}`,
    postCardSharedFallback: (name: string, group: string) => `${name} delte et opslag i ${group}`,
    eventCardFallback: (group: string) => `Ny begivenhed i ${group}`,
    lastPostBy: (name: string) => `${name} lavede et opslag`,
    lastPostSharedBy: (name: string) => `${name} delte et opslag`,
    lastPost: "Nyt opslag",
    lastEvent: "Ny begivenhed",
    postCardPushOnlyGroupChat: "Kun en gruppechat har notifikationer om nye opslag",
    mutedUntilOutOfRange: (days: number) => `Lyden kan slås fra til et tidspunkt i fremtiden, højst ${days} dage frem`,
  },
  en: {
    noSharedGroup: "You can only message people you share a group with",
    recipientSharedGroupsOnly: "This person only takes messages from their contacts and people in a shared group",
    recipientContactsOnly: "This person only takes messages from their contacts",
    recipientsSharedGroupsOnly: (names) =>
      `${join(names, "and")} only ${names.length === 1 ? "takes" : "take"} messages from their contacts and people in a shared group`,
    recipientsContactsOnly: (names) =>
      `${join(names, "and")} only ${names.length === 1 ? "takes" : "take"} messages from their contacts`,
    noSharedGroupWith: (names) => `You can only write to ${join(names, "and")} if you share a group`,
    tooManyParticipants: (max) => `A conversation can have at most ${max} participants`,
    noRecipient: "Choose at least one recipient",
    noPostParticipants: "There's nobody else on this post you can write to",
    acceptBeforeAdding: "Accept the conversation before you add participants",
    oneToOneStartsGroup: "Nobody else can be added to a conversation between two. Start a group instead.",
    onlyGroupsNamed: "Only conversations with several participants can have a name",
    notAGroupChat: "Only a group's chat can be joined.",
    selfCannotBeLeft: "Your notes to yourself can't be left.",
    inviteLinkOnlyGroups: "Only group conversations can have an invite link",
    inviteLinkNotAllowed: "You can't make an invite link for this conversation",
    cannotRemoveHere: "You can't remove participants from this conversation",
    cannotRemoveSelf: "You can't remove yourself. Leave the conversation instead.",
    unnamedGroupConversation: "a group conversation",
    silentGroupNeedsMessage: (names) =>
      `You haven't messaged with ${names} before. Write a first message to start the conversation.`,
    reportNoTarget: "Choose who you want to report",
    reportSelf: "You can't report yourself",
    reportDuplicate: "You've already reported this person in this conversation",
    reportUnsharedGroup: "You don't share that group with this person",
    reportChooseGroup: "Choose one of the groups you share",
    reportIllegalNoGroup: "A report of illegal content goes to Theta, not to a group",
    reportIllegalOtherNeedsText: "Say briefly what is illegal when you choose Other illegal content",
    reportNoEvidence: "You can only report someone who has written in the conversation",
    oneCursor: "Use only one of ?cursor=, ?before= or ?after=.",
    searchTooShort: "Type at least two characters to search.",
    attachmentNotHere:
      "The file doesn't exist, belongs to another user or was uploaded somewhere else.",
    noBody: "Write a message",
    bodyTooLong: (n) => `The message can be at most ${n.toLocaleString("en-GB")} characters.`,
    cannotMarkUnread: "That message can't be marked as unread.",
    deleteOwnOnly: "You can only delete your own messages.",
    editOwnOnly: "You can only edit your own messages.",
    notSentYet: "The message hasn't been sent yet. Delete it and send it again.",
    emojiNotShared: "This emoji isn't available in the groups you share",
    reportAlreadyResolved: "The report has already been handled.",
    onlyAdminsHandleReports: "Only the group's admins can handle reports.",
    conversationsPerDay: (n) =>
      `You can start at most ${n} conversations a day. Try again later.`,
    reportsPerDay: (n) =>
      `You can send at most ${n} reports a day. Try again later.`,
    postCardFallback: (group) => `New post in ${group}`,
    postCardSharedFallback: (name, group) => `${name} shared a post in ${group}`,
    eventCardFallback: (group) => `New event in ${group}`,
    lastPostBy: (name) => `${name} made a post`,
    lastPostSharedBy: (name) => `${name} shared a post`,
    lastPost: "New post",
    lastEvent: "New event",
    postCardPushOnlyGroupChat: "Only a group chat has notifications about new posts",
    mutedUntilOutOfRange: (days) => `A conversation can be muted until a time in the future, at most ${days} days ahead`,
  },
  kl: {
    noSharedGroup: "Eqimattami peqatigisatit kisiissa avitseqatigisinnaavatit.",
    recipientSharedGroupsOnly: "Uuma eqimattani ataatsimoorfiusuni oqariartuutit taamaallaat pissarsiarisinnaavai",
    recipientsSharedGroupsOnly: (names) =>
      `${klCase(join(names, "aamma"), "-mi", "-imi")} taamaallaat oqariartuutit eqimattani ataatsimoorfiusuneersut tiguneqarsinnaapput`,
    // Unreviewed Greenlandic drafts (Kontakter R13): klPending, so readers get the Danish.
    recipientContactsOnly: "Uuma attavigisaminit kisimik oqariartuutit pissarsiarisinnaavai",
    recipientsContactsOnly: (names) =>
      `${klCase(join(names, "aamma"), "-mi", "-imi")} taamaallaat oqariartuutit attavigisaminneersut tiguneqarsinnaapput`,
    noSharedGroupWith: (names) =>
      `${join(names, "aamma")} allaffigisinnaavat eqimattami peqatigiikkussi.`,
    tooManyParticipants: (max) => `Oqaloqatigiinnermi peqataasut ${max}-t sinnersinnaanngilaat`,
    noRecipient: "Tigusisussamik ikinnerpaamik ataatsimik toqqaagit.",
    noPostParticipants: "Allagarsiussami peqataasunik allanik allaffigisinnaasaqanngilatit",
    // English until translated: no guessed Greenlandic (OSO-1630).
    acceptBeforeAdding: "Peqataasunik ilanngussitinnak oqaloqatigiinneq akueriuk",
    // Unreviewed Greenlandic draft (Start en gruppe); klPending.
    oneToOneStartsGroup: "Marluinnaat oqaloqatigiinnerannut allanik ilanngussisoqarsinnaanngilaq. Taarsiullugu eqimattamik aallartitsigit.",
    onlyGroupsNamed: "Oqaloqatigiinnerit arlalinnit peqataaffigineqartut kisimik atserneqarsinnaapput",
    // Unreviewed Greenlandic (opt-in group chats, 2026-12-08); in klPending.
    notAGroupChat: "Eqimattap oqaloqatigiiffia kisimi ilanngutiffigineqarsinnaavoq.",
    selfCannotBeLeft: "Allattukkatit qimanneqarsinnaanngillat.",
    // Unreviewed Greenlandic drafts (OSO-1713, round 4): klPending, so readers get the Danish.
    inviteLinkOnlyGroups: "Eqimattami oqaloqatigiinnerit kisimik qaaqqusissummut linkeqarsinnaapput",
    inviteLinkNotAllowed: "Oqaloqatigiinnermut uunga qaaqqusissummut linkimik pilersitsisinnaanngilatit",
    cannotRemoveHere: "Oqaloqatigiinnermi uani peqataasut peersinnaanngilatit",
    cannotRemoveSelf: "Imminut peersinnaanngilatit. Taarsiullugu oqaloqatigiinneq qimaguk.",
    unnamedGroupConversation: "eqimattami oqaloqatigiinneq",
    // `names` is one name or several joined by ", ": the verb's object agrees (-nngilat him/her, -nngilatit them).
    silentGroupNeedsMessage: (names) =>
      `Siornatigut ${names} ${names.includes(", ") ? "allaqatigisimanngilatit" : "allaqatigisimanngilat"}. Oqaloqatigiinneq aallartinniarlugu oqariartuummik allaqqaarit.`,
    reportNoTarget: "Sorleq nalunaarutiginiarnerlugu toqqaruk",
    reportSelf: "Imminut nalunaarutigisinnaanngilatit",
    reportDuplicate: "Inuk una oqaloqatigiinnermi matumani nalunaarutigereerpat",
    reportUnsharedGroup: "Inuk taanna eqimattami peqatiginngilat.",
    reportChooseGroup: "Eqimattani ataatsimoorfigisassi arlaat toqqaruk",
    // English until translated: no guessed Greenlandic.
    reportIllegalNoGroup: "Inatsisinut unioqqutitsinermik nalunaarutiginninneq Theta-mut ingerlavoq, eqimattamuunngitsoq",
    reportIllegalOtherNeedsText: "Inatsisinut unioqqutitsineq alla toqqarukku, suna inatsisinut unioqqutitsinersoq naatsumik allaguk",
    reportNoEvidence: "Oqaloqatigiinnermi allannikkut taamaallaat nalunaarutigisinnaavatit",
    oneCursor: "?cursor=, ?before= imaluunniit ?after= ataaseq kisiat atoruk.",
    searchTooShort: "Ujaasinissamut naqinnerit minnerpaamik marluk allakkit.",
    attachmentNotHere:
      "Fili nassaassaanngilaq, atuisup allap pigaa imaluunniit allap uploadigaraa.",
    noBody: "Oqariartuummik allagit",
    // Unreviewed draft, after groups' `descriptionTooLong`; klPending.
    bodyTooLong: (n) => `Oqariartuut naqinnernik ${n} sinnerlugit imaqarsinnaanngilaq.`,
    cannotMarkUnread: "Oqariartuut taanna atuarneqanngitsutut nalunaaqutserneqarsinnaanngilaq.",
    deleteOwnOnly: "Nammineq oqariartuutitit kisiisa peersinnaavatit.",
    editOwnOnly: "Nammineq oqariartuutitit kisiisa aaqqissorsinnaavatit.",
    notSentYet: "Oqariartuut suli nassiunneqanngilaq. Peeruk nassitseqqillutillu.",
    emojiNotShared: "Emoji una eqimattami peqataaffigisanni atorneqarsinnaanngilaq",
    reportAlreadyResolved: "Nalunaarutiginninneq suliarineqareerpoq.",
    onlyAdminsHandleReports: "Eqimattat aqutsisui kisimik nalunaarutiginninnernik suliaqarsinnaapput.",
    conversationsPerDay: (n) =>
      `Ullormut annerpaamik oqaloqatigiinnerit ${n} aallartissinnaavatit. Kingusinnerusukkut misileeqqikkina.`,
    reportsPerDay: (n) =>
      `Ullormut nalunaarutigisinninnaasatit amerlanerpaamik ${n}-upput. Kingusinnerusukkut misileeqqikkina.`,
    // Unreviewed Greenlandic (OSO-1611), from words already in use here:
    // "allagarsiussaq" (post), "pisussaq" (event), "ilanngussisimavoq" (posted).
    postCardFallback: (group) => `${klCase(group, "-mi", "-imi")} allagarsiussaq nutaaq`,
    postCardSharedFallback: (name, group) => `${klCase(name, "-p", "-ip")} allagarsiussaq ${klCase(group, "-mi", "-imi")} siammarpaa`,
    eventCardFallback: (group) => `${klCase(group, "-mi", "-imi")} pisussaq nutaaq`,
    lastPostBy: (name) => `${name} allagarsiussamik allappoq`,
    lastPostSharedBy: (name) => `${klCase(name, "-p", "-ip")} allagarsiussaq siammarpaa`,
    lastPost: "Allagarsiussaq nutaaq",
    lastEvent: "Pisussaq nutaaq",
    // English until translated: no guessed Greenlandic.
    postCardPushOnlyGroupChat: "Eqimattami oqaloqatigiinneq kisimi allagarsiussat nutaat pillugit nalunaaruteqartarpoq",
    mutedUntilOutOfRange: (days) => `Nipaa siunissami piffissaq aalajangersimasoq tikillugu qaminneqarsinnaavoq, annerpaamik ullut ${days} siumut`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "notAGroupChat", "bodyTooLong", "oneToOneStartsGroup",
    // Kontakter R13: the setting's middle level now names contacts too.
    "recipientSharedGroupsOnly", "recipientsSharedGroupsOnly", "recipientContactsOnly", "recipientsContactsOnly",
  ],
});
