import { defineMessages, klCase } from "../core";

/**
 * Mandatory verification (OSO-1577): the sheet an unverified person meets, the
 * request for a meeting, the nudge that names the date, the "Verificeret af
 * Theta" badge and what is kept for them until they are verified.
 *
 * THE SAME SENTENCES AS THE APP'S (`mobile/src/i18n/messages/verification.ts`):
 * reword one, reword the other.
 *
 * Every side is written out key by key, the Danish included. The Greenlandic
 * review tool reads a module's sides as object literals with one property per
 * text: a side that is a reference (`kl: da`) or a spread is empty to it, and
 * a module whose `da` is a reference is not listed at all.
 */
export default defineMessages({
  da: {
    // The sheet
    sheetTitle: "Bekræft med MitID, at du er et rigtigt menneske",
    sheetWhy:
      "På Theta møder du rigtige mennesker. Derfor skal du være verificeret, før du kan skrive opslag, kommentere, reagere, blive medlem af grupper og sende beskeder. Du kan stadig læse med.",
    sheetWhyAnnounced: (date: string) =>
      `På Theta møder du rigtige mennesker. Fra den ${date} skal du være verificeret for at skrive opslag, kommentere, reagere, blive medlem af grupper og sende beskeder.`,
    sheetMitidHint: "Det tager under et minut med MitID og skal kun gøres én gang.",
    noMitid: "Har du ikke MitID?",
    whyLink: "Hvorfor skal jeg verificere mig?",
    mitidPromise:
      "Vi bruger kun MitID til at tjekke, at den samme person ikke opretter flere konti. Vi gemmer hverken dit CPR-nummer eller andre oplysninger, der kan bruges til at identificere dig personligt.",
    // True for a group you join straight into and for one whose admins must say yes.
    heldTitle: "Dit ønske om at blive medlem er gemt",
    heldBody:
      "Vi husker det for dig. Så snart du er verificeret, bliver du medlem, eller din anmodning bliver sendt til gruppens administratorer.",
    // The meeting request
    requestTitle: "Bliv verificeret af Theta",
    requestIntro:
      "Kan du ikke bruge MitID, kan vi verificere dig i et kort videomøde. Du viser et pas eller kørekort med dit CPR-nummer til kameraet. Du sender os ikke noget. Det kan tage op til 7 dage, før vi vender tilbage, men vi prøver at komme igennem anmodningerne så hurtigt som muligt.",
    reasonLabel: "Hvorfor kan du ikke bruge MitID?",
    consentLabel:
      "Jeg giver samtykke til, at Theta ser mit CPR-nummer i mødet og kun gemmer en envejskode af det, så samme nummer ikke kan verificere to konti.",
    send: "Send anmodning",
    sending: "Sender…",
    back: "Tilbage til MitID",
    requestFailed: "Anmodningen blev ikke sendt. Prøv igen.",
    sentTitle: "Anmodning sendt",
    sentBody: "Vi skriver til dig for at aftale et tidspunkt for videomødet. Det kan tage op til 7 dage, men vi prøver at svare så hurtigt som muligt.",
    sentOn: (date: string) => `Sendt den ${date}`,
    // The nudge, once a date is set
    announcedTitle: (date: string) => `Bliv verificeret inden den ${date}`,
    announcedBody: (date: string) =>
      `Fra den ${date} skal du være verificeret for at skrive opslag, kommentere, reagere, blive medlem af grupper og sende beskeder. Det tager under et minut med MitID.`,
    enforcedTitle: "Du kan læse med, men ikke deltage endnu",
    enforcedBody:
      "Du skal være verificeret for at skrive opslag, kommentere, reagere, blive medlem af grupper og sende beskeder. Det tager under et minut med MitID.",
    // Badge and status
    verifiedByTheta: "Verificeret af Theta",
    confirmedByTheta: (date: string) => `Bekræftet af Theta den ${date}`,
    byThetaExplained: "Theta har bekræftet din identitet. Du kan også tilføje MitID; så står der MitID på dit mærke.",
    // What is kept until then
    heldHeading: "Venter på, at du bliver verificeret",
    heldJoinsIntro: "Du bliver medlem af disse grupper, eller din anmodning bliver sendt, så snart du er verificeret:",
    heldGroupsIntro: "Disse fællesskaber bliver oprettet, så snart du er verificeret:",
    withdraw: "Fortryd",
    withdrawJoin: (group: string) => `Fortryd dit ønske om at blive medlem af ${group}`,
    withdrawGroup: (name: string) => `Fortryd oprettelsen af ${name}`,
    withdrawFailed: "Det kunne ikke fortrydes. Prøv igen.",
    // After MitID
    joinedGroups: "Du er nu medlem af:",
    requestedGroups: "Din anmodning er sendt til:",
    createdGroups: "Dit fællesskab er oprettet:",
    // Signup and the welcome screen
    signupTitle: "Bekræft, at du er dig",
    lookAroundFirst: "Kig dig omkring først",
    signupKept: (groups: string) => `${groups} venter på dig. Du bliver medlem, eller din anmodning bliver sendt, så snart du er verificeret.`,
    // The launch page
    // To the writer: the other person in a conversation is read-only
    recipientReadOnly: (name: string) => `${name} er ikke verificeret endnu og kan først svare, når det er sket.`,
    launchTitle: "Ét skridt mangler: bekræft, at du er dig",
    launchBody: (name: string) =>
      `Vi har gemt ${name}. Fællesskabet bliver oprettet, så snart du er verificeret. Det tager under et minut med MitID.`,
    launchMeeting:
      "Kan du ikke bruge MitID, kan vi verificere dig i et kort videomøde. Dit fællesskab bliver oprettet, så snart Theta har verificeret dig.",
    launchHint: "Før fællesskabet bliver oprettet, skal du bekræfte, at du er dig, med MitID.",
    launchCreated: (name: string) => `Du er verificeret, og ${name} er oprettet.`,
    launchCreating: (name: string) => `Du er verificeret. ${name} bliver oprettet…`,
    launchSeeGroups: "Se dine grupper",
    // Events
    guestSignupHint: "Du er ikke verificeret endnu, så du tilmelder dig som gæst.",
    // DMs
    dmReadOnly: "Du skal være verificeret, før du kan svare.",
    dmVerify: "Bliv verificeret",
    confirmWithMitid: "Bekræft, at du er dig, med MitID",
    heldNext: "Så snart du er verificeret, bliver du medlem, eller din anmodning bliver sendt til gruppens administratorer.",
  },
  en: {
    // The sheet
    sheetTitle: "Confirm with MitID that you're a real person",
    sheetWhy:
      "On Theta you meet real people. That's why you need to be verified before you can post, comment, react, join groups and send messages. You can still read along.",
    sheetWhyAnnounced: (date) =>
      `On Theta you meet real people. From ${date} you need to be verified to post, comment, react, join groups and send messages.`,
    sheetMitidHint: "It takes less than a minute with MitID, and you only do it once.",
    noMitid: "Don't have MitID?",
    whyLink: "Why do I have to verify?",
    mitidPromise:
      "We only use MitID to check that the same person doesn't create several accounts. We keep neither your CPR number nor anything else that can be used to identify you personally.",
    heldTitle: "Your request to join is saved",
    heldBody:
      "We'll remember it for you. As soon as you're verified you become a member, or your request is sent to the group's admins.",
    // The meeting request
    requestTitle: "Get verified by Theta",
    requestIntro:
      "If you can't use MitID, we can verify you in a short video meeting. You show a passport or driving licence with your CPR number to the camera. You don't send us anything. It can take up to 7 days before you hear from us, but we try to get through the requests as quickly as we can.",
    reasonLabel: "Why can't you use MitID?",
    consentLabel:
      "I consent to Theta seeing my CPR number in the meeting and storing only a one-way code of it, so the same number can't verify two accounts.",
    send: "Send request",
    sending: "Sending…",
    back: "Back to MitID",
    requestFailed: "The request wasn't sent. Please try again.",
    sentTitle: "Request sent",
    sentBody: "We'll write to you to arrange a time for the video meeting. It can take up to 7 days, but we try to answer as quickly as we can.",
    sentOn: (date) => `Sent ${date}`,
    // The nudge, once a date is set
    announcedTitle: (date) => `Get verified before ${date}`,
    announcedBody: (date) =>
      `From ${date} you need to be verified to post, comment, react, join groups and send messages. It takes less than a minute with MitID.`,
    enforcedTitle: "You can read, but not take part yet",
    enforcedBody:
      "You need to be verified to post, comment, react, join groups and send messages. It takes less than a minute with MitID.",
    // Badge and status
    verifiedByTheta: "Verified by Theta",
    confirmedByTheta: (date) => `Confirmed by Theta on ${date}`,
    byThetaExplained: "Theta has confirmed your identity. You can add MitID as well; your badge then says MitID.",
    // What is kept until then
    heldHeading: "Waiting for you to be verified",
    heldJoinsIntro: "You become a member of these groups, or your request is sent, as soon as you're verified:",
    heldGroupsIntro: "These communities are created as soon as you're verified:",
    withdraw: "Undo",
    withdrawJoin: (group) => `Undo your wish to join ${group}`,
    withdrawGroup: (name) => `Undo creating ${name}`,
    withdrawFailed: "That couldn't be undone. Try again.",
    // After MitID
    joinedGroups: "You're now a member of:",
    requestedGroups: "Your request has been sent to:",
    createdGroups: "Your community has been created:",
    // Signup and the welcome screen
    signupTitle: "Confirm it's really you",
    lookAroundFirst: "Look around first",
    signupKept: (groups) => `${groups} is waiting for you. You become a member, or your request is sent, as soon as you are verified.`,
    // The launch page
    recipientReadOnly: (name: string) => `${name} isn't verified yet and can't reply until they are.`,
    launchTitle: "One step left: confirm it's really you",
    launchBody: (name) =>
      `We have saved ${name}. The community is created as soon as you're verified. It takes less than a minute with MitID.`,
    launchMeeting:
      "If you can't use MitID, we can verify you in a short video meeting. Your community is created as soon as Theta has verified you.",
    launchHint: "Before the community is created, you confirm it's really you with MitID.",
    launchCreated: (name) => `You're verified, and ${name} has been created.`,
    launchCreating: (name) => `You're verified. ${name} is being created…`,
    launchSeeGroups: "See your groups",
    // Events
    guestSignupHint: "You're not verified yet, so you sign up as a guest.",
    // DMs
    dmReadOnly: "You need to be verified before you can reply.",
    dmVerify: "Get verified",
    confirmWithMitid: "Confirm it's really you with MitID",
    heldNext: "As soon as you're verified you become a member, or your request is sent to the group's admins.",
  },
  // Reviewed by the translator in round 3 (2026-12). A text about CPR numbers
  // or consent that she has not approved stays in klPending: a wrong sentence
  // about them must not reach anyone.
  kl: {
    // The sheet
    sheetTitle: "Illiunerit MitID atorlugu uppernarsaruk",
    sheetWhy:
      "Theta-mi inuit piviusut naapittarpatit. Taamaattumik allagarsiussanik allanniaruit, oqaaseqarniaruit, qisuariarniaruit, eqimattanut ilaasortanngorniaruit oqariartuutinilluunniit nassiussiniaruit uppernarsarneqarsimasariaqarputit. Suli atuarsinnaavutit.",
    sheetWhyAnnounced: (date) =>
      `Theta-mi inuit piviusut naapittarpatit. Ulloq ${date} aallarnerfigalugu allagarsiussanik allanniaruit, oqaaseqarniaruit, qisuariarniaruit, eqimattanut ilaasortanngorniaruit oqariartuutinilluunniit nassiussiniaruit uppernarsarneqarsimasariaqarputit.`,
    sheetMitidHint: "MitID atorlugu minutsi ataaseq inorlugu sivisussuseqarpoq, ataasiarlunilu taamaallaat pisariaqarpoq.",
    noMitid: "MitID-mik peqanngilatit?",
    whyLink: "Sooq kinaassusera uppernarsartariaqarpara?",
    mitidPromise:
      "MitID taamaallaat atorparput inuk ataaseq kontonik arlalinnik pilersitsinnginnersoq misissorniarlugu. CPR-normut toqqorneq ajorparput, paasissutissallu allat inuttut ilisarineqarnissannut atorneqarsinnaasut toqqorneq ajorpavut.",
    heldTitle: "Ilaasortanngorusunnerit toqqorneqarpoq",
    heldBody:
      "Sinnerlutit eqqaamassavarput. Uppernarsarneqarniariaruit ilaasortanngussaatit imaluunniit qinnuteqaatit eqimattami aqutsisunut nassiunneqassaaq.",
    // The meeting request
    requestTitle: "Theta-mit uppernarsartigit",
    requestIntro:
      "MitID atorsinnaanngikkukku videokkut sivikitsumik uppernarsaatissavatsigit. Passinni biilernermulluunniit allagartanni inuttut normut allassimasoq assiliissummut takutissavat. Nassissanngilatsigut. Ullut 7-it tikillugit ingerlasinnaapput utertigineqarnissannut, qinnuteqaatilli piaartumik suliariniartarpagut.",
    reasonLabel: "Sooq MitID atorsinnaanngiliuk?",
    consentLabel:
      "Akueraara Thetap naapinnermi inuup normora takussagaa taamaallaallu taassuma kodia utertinneqarsinnaanngitsoq toqqussagaa, normu taanna kontonut marlunnut uppernarsaataannginniassammat.",
    send: "Qinnuteqaat nassiuguk",
    sending: "Nassiunneqarpoq…",
    back: "MitID-mut uterit",
    requestFailed: "Qinnuteqaat nassiunneqanngilaq. Misileeqqigit.",
    sentTitle: "Qinnuteqaat nassiunneqarpoq",
    sentBody: "Videokkut ataatsimiinnissaq qaqugu pissanersoq isumaqatigiissutiginiarlugu allaffigaatsigit. Ullut 7-it tikillugit ingerlasinnaapput sapinngisamilli piaartumik akissuteqassaagut.",
    sentOn: (date) => `Nassiunneqarpoq ${date}`,
    // The nudge, once a date is set
    announcedTitle: (date) => `Kinaassutsit ${date} sioqqullugu uppernarsaruk`,
    announcedBody: (date) =>
      `Ulloq ${date} aallarnerfigalugu allagarsiussanik allanniaruit, oqaaseqarniaruit, qisuariarniaruit, eqimattanut ilaasortanngorniaruit oqariartuutinilluunniit nassiussiniaruit uppernarsarneqarsimasariaqarputit. MitID atorlugu minutsi ataaseq inorlugu sivisussuseqarpoq.`,
    enforcedTitle: "Atuarsinnaavutit, kisianni suli peqataasinnaanngilatit",
    enforcedBody:
      "Allagarsiussanik allanniaruit, oqaaseqarniaruit, qisuariarniaruit, eqimattanut ilaasortanngorniaruit oqariartuutinilluunniit nassiussiniaruit uppernarsarneqarsimasariaqarputit. MitID atorlugu minutsi ataaseq inorlugu sivisussuseqarpoq.",
    // Badge and status
    verifiedByTheta: "Theta-mit uppernarsarneqarpoq",
    confirmedByTheta: (date) => `Theta-mit uppernarsarneqarpoq ${date}`,
    byThetaExplained: "Theta-p kinaassutsit uppernarsarpaa. MitID aamma ilanngussinnaavat; taava ilisarnaatinni MitID allassimassaaq.",
    // What is kept until then
    heldHeading: "Uppernarsarneqarnissat utaqqineqarpoq",
    heldJoinsIntro: "Uppernarsarneqariaruit eqimattanut makkununnga ilaasortanngussaatit, imaluunniit qinnuteqaatit nassiunneqassaaq:",
    heldGroupsIntro: "Peqatigiinnerit makku uppernarsarneqariaruit pilersinneqassapput:",
    withdraw: "Peqqissimigit",
    withdrawJoin: (group) => `Peqqissimigit: ${klCase(group, "-mut", "-imut")} ilaasortanngorniarnerit`,
    withdrawGroup: (name) => `Peqqissimigit: ${klCase(name, "-mik", "-imik")} pilersitsiniarneq`,
    withdrawFailed: "Peqqissimissutigineqarsinnaanngilaq. Misileeqqigit.",
    // After MitID
    joinedGroups: "Maanna uani ilaasortaavutit:",
    requestedGroups: "Qinnuteqaatit uunga nassiunneqarpoq:",
    createdGroups: "Peqatigiinnerit pilersinneqarpoq:",
    // Signup and the welcome screen
    signupTitle: "Illiunerit uppernarsaruk",
    lookAroundFirst: "Misissueqqaarit",
    signupKept: (groups) => `${klCase(groups, "-p", "-ip")} utaqqivaatit. Uppernarsarneqariaruit ilaasortanngussaatit imaluunniit qinnuteqaatit nassiunneqassaaq.`,
    // The launch page
    recipientReadOnly: (name: string) => `${name} suli uppernarsarneqanngilaq, uppernarsarneqareeruni aatsaat akisinnaassaaq.`,
    launchTitle: "Ataatsimik alloriarnissat amigaataavoq. Illiunerit uppernarsaruk",
    launchBody: (name) =>
      `${name} toqqorparput. Uppernarsarneqariaruit peqatigiinneq pilersinneqassaaq. MitID atorlugu minutsi ataaseq inorlugu sivisussuseqarpoq.`,
    launchMeeting:
      "MitID atorsinnaanngikkukku videokkut sivikitsumik kinaanerit uppernarsartissinnaavarput. Peqatigiinnerit pilersinneqassaaq Thetamit uppernarsarneqareeruit.",
    launchHint: "Peqatigiinneq pilersinneqartinnagu MitID atorlugu illiunerit uppernarsassavat.",
    launchCreated: (name) => `Uppernarsarneqarputit, aamma ${name} pilersinneqareerpoq.`,
    launchCreating: (name) => `Uppernarsarneqarputit. ${name} pilersinneqarpoq…`,
    launchSeeGroups: "Eqimattat peqataaffigisatit takukkit",
    // Events
    guestSignupHint: "Suli uppernarsarneqanngilatit, taamaattumik pulaartutut nalunaarsorneqassaatit.",
    // DMs
    dmReadOnly: "Akissuteqarniaruit uppernarsarneqaqqaartariaqarputit.",
    dmVerify: "Uppernarsartigit",
    confirmWithMitid: "Illiunerit MitID atorlugu uppernarsaruk",
    heldNext: "Uppernarsarneqarniariaruit ilaasortanngussaatit imaluunniit qinnuteqaatit eqimattami aqutsisunut nassiunneqassaaq.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["consentLabel", "sheetTitle", "sheetMitidHint", "confirmWithMitid", "heldNext"],
});
