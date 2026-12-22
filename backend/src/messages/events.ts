import { defineMessages, klNum } from "../lib/i18n.ts";

/** Events, sign-ups and an event's discussion. */
export default defineMessages({
  da: {
    toAfterFrom: "`to` skal ligge efter `from`.",
    /** OSO-1283. */
    seriesUntil: "Vælg en slutdato efter første dato og højst et år frem.",
    discussionHasFiles:
      "Diskussionen indeholder filer. Ændringen ville gøre dem synlige for flere end begivenheden selv — fjern filerne først.",
    memberToSignUp: "Du skal være medlem af en af begivenhedens grupper for at tilmelde dig.",
    memberToDiscuss:
      "Du skal være medlem af den gruppe, begivenhedens diskussion ligger i, for at skrive her.",
    noFilesInPublicDiscussion:
      "Begivenheden er privat, men diskussionen ligger i en offentlig gruppe. Filer kan ikke vedhæftes her.",
    noFilesInPublicDiscussionField:
      "Filer kan ikke vedhæftes en privat begivenheds diskussion i en offentlig gruppe.",
    attachmentIsData: "En vedhæftet fil er data, ikke tekst.",
    imageAsFile: "Et billede skal vedhæftes som fil, ikke skrives ind i teksten.",
    mentionedFileNotAttached:
      "En fil, der kun er nævnt i teksten, vedhæftes ikke. " +
      "Send den i feltet `attachments`.",
    externalImage:
      "Adressen peger uden for Theta. Læg billedet op som " +
      "en fil, og send dens `uploadId` i feltet `attachments`.",
    cannotEdit: "Du kan ikke redigere denne begivenhed.",
    groupsNotFound: "En eller flere grupper findes ikke.",
    activeMemberOfAll: "Du skal være aktivt medlem af alle de grupper, begivenheden lægges i.",
    notIsoDate: "skal være en ISO 8601-dato",
    publicAndPrivate: "En begivenhed kan ikke være både offentlig og privat.",
    groupsRequired: "Vælg mindst én gruppe, eller opret begivenheden uden gruppe.",
    grouplessShape:
      "En begivenhed uden gruppe er åben for alle med linket. Den kan ikke være privat, gentages eller have en arrangerende gruppe eller en tilmeldingsgruppe.",
    listedNeedsGroupless: "Kun en begivenhed uden gruppe kan vises på Theta.",
    cannotRemoveAttendees: "Du kan ikke fjerne deltagere fra denne begivenhed.",
    cannotRemoveAuthor: "Den, der oprettede begivenheden, kan ikke fjernes.",
    removedFromEvent: "Arrangørerne har fjernet dig fra begivenheden.",
    openSignupNeedsPublic:
      "Åben tilmelding kræver en offentlig begivenhed i en gruppe, der tillader offentlige opslag og begivenheder.",
    signupGroupNeedsOpenSignup: "Tilmeldte kan kun blive medlem af en gruppe, når tilmeldingen er åben.",
    signupGroupNotHost: "Gruppen skal være en af begivenhedens grupper.",
    pinOutsideDenmark: "Nålen skal sidde i Danmark.",
    locationUrlInvalid: "Linket til stedet skal være en webadresse, fx albumklubben.dk eller https://maps.app.goo.gl/…",
    faqTooMany: (n: number) => `En begivenhed kan højst have ${n} spørgsmål.`,
    faqQuestionRequired: "Hvert spørgsmål skal have en tekst.",
    faqAnswerRequired: "Hvert spørgsmål skal have et svar.",
    cannotDelete: "Du kan ikke aflyse denne begivenhed.",
    cannotManageEditors: "Du kan ikke tilføje eller fjerne redaktører på denne begivenhed.",
    cannotChangeGroups: "Kun arrangøren kan ændre, hvilke grupper begivenheden er i.",
    editorNotMember: "Redaktøren skal være medlem af en af begivenhedens grupper.",
    editorNotAttendee: "En medarrangør skal have svaret, at de deltager eller er interesserede.",
    hostGroupNotAdmin: "Kun gruppens administratorer kan ændre, hvem der arrangerer begivenheden.",
    hostGroupLeaving: "Gruppen arrangerer begivenheden. Skift arrangør, før du fjerner gruppen.",
    approvalRequired:
      "Begivenheden er efter invitation. Send en anmodning om at deltage, så tager arrangørerne stilling.",
    requestDeclined: "Arrangørerne har afvist din anmodning om at deltage.",
    requestNotNeeded: "Du er inviteret og kan tilmelde dig direkte.",
    requestNotOpen: "Du kan ikke anmode om at deltage i denne begivenhed.",
    cannotManageAttendance: "Du kan ikke styre tilmeldingerne til denne begivenhed.",
    notInviteOnly: "Begivenheden er ikke efter invitation.",
    messageOnlyOnDecline: "En besked kan kun sendes med et afslag.",
    inviteeEmailInvalid: "Ugyldig e-mailadresse.",
    tooManyInvitees: (n: number) => `Listen kan højst have ${n} e-mailadresser.`,
    /** OSO-2342: invites by name to people you share no group with and have not as a contact. */
    strangerInvitesPerDay: (n: number) =>
      `Du kan højst invitere ${n} personer om dagen, som du ikke er i gruppe med eller har som kontakt. Prøv igen senere, eller invitér færre.`,
    namedInvitesPerDay: (n: number) => `Du kan højst invitere ${n} personer om dagen. Prøv igen senere, eller invitér færre.`,
    /** OSO-2357: the place filter on `GET /events`. */
    placeOutsideDenmark: "Stedet skal ligge i Danmark.",
    placeTwice: "Angiv enten `lat` og `lng` eller `near`, ikke begge.",
    nearestNeedsPlace: "Sortering efter afstand kræver et sted: `lat` og `lng` eller `near`.",
    unplacedWithPlace: "`placed=false` kan ikke bruges sammen med et sted.",
    municipality: (name: string) => (name === "København" ? "Københavns Kommune" : `${name} Kommune`),
  },
  en: {
    toAfterFrom: "`to` must be after `from`.",
    seriesUntil: "Pick an end date after the first date and at most a year ahead.",
    discussionHasFiles:
      "The discussion contains files. This change would make them visible to more people than the event itself — remove the files first.",
    memberToSignUp: "You need to be a member of one of the event's groups to sign up.",
    memberToDiscuss:
      "You need to be a member of the group the event's discussion is in to write here.",
    noFilesInPublicDiscussion:
      "The event is private, but the discussion is in a public group. Files can't be attached here.",
    noFilesInPublicDiscussionField:
      "Files can't be attached to a private event's discussion in a public group.",
    attachmentIsData: "An attachment is data, not text.",
    imageAsFile: "An image must be attached as a file, not written into the text.",
    mentionedFileNotAttached:
      "A file that is only mentioned in the text isn't attached. " +
      "Send it in the `attachments` field.",
    externalImage:
      "The address points outside Theta. Upload the image as " +
      "a file, and send its `uploadId` in the `attachments` field.",
    cannotEdit: "You can't edit this event.",
    groupsNotFound: "One or more groups don't exist.",
    activeMemberOfAll: "You need to be an active member of every group the event is posted in.",
    notIsoDate: "must be an ISO 8601 date",
    publicAndPrivate: "An event can't be both public and private.",
    groupsRequired: "Pick at least one group, or create the event without a group.",
    grouplessShape:
      "An event without a group is open to anyone with the link. It can't be private, repeat, or have an organizing group or a sign-up group.",
    listedNeedsGroupless: "Only an event without a group can be shown on Theta.",
    cannotRemoveAttendees: "You can't remove people from this event.",
    cannotRemoveAuthor: "The person who created the event can't be removed.",
    removedFromEvent: "The organizers have removed you from this event.",
    openSignupNeedsPublic:
      "Open sign-up needs a public event in a group that allows public posts and events.",
    signupGroupNeedsOpenSignup: "People who sign up can only join a group when sign-up is open.",
    signupGroupNotHost: "The group must be one of the event's groups.",
    pinOutsideDenmark: "The pin must be in Denmark.",
    locationUrlInvalid: "The link to the place must be a web address, e.g. albumklubben.dk or https://maps.app.goo.gl/…",
    faqTooMany: (n) => `An event can have at most ${n} questions.`,
    faqQuestionRequired: "Every question needs some text.",
    faqAnswerRequired: "Every question needs an answer.",
    cannotDelete: "You can't cancel this event.",
    cannotManageEditors: "You can't add or remove editors on this event.",
    cannotChangeGroups: "Only the organizer can change which groups the event is in.",
    editorNotMember: "An editor must be a member of one of the event's groups.",
    editorNotAttendee: "A co-organizer must have answered that they are going or interested.",
    hostGroupNotAdmin: "Only the group's admins can change who organizes the event.",
    hostGroupLeaving: "The group organizes the event. Change the organizer before you remove the group.",
    approvalRequired:
      "This event is by invitation. Send a request to attend and the organisers will decide.",
    requestDeclined: "The organisers have declined your request to attend.",
    requestNotNeeded: "You're invited and can sign up directly.",
    requestNotOpen: "You can't request to attend this event.",
    cannotManageAttendance: "You can't manage sign-ups for this event.",
    notInviteOnly: "This event is not by invitation.",
    messageOnlyOnDecline: "A message can only be sent with a decline.",
    inviteeEmailInvalid: "Invalid email address.",
    tooManyInvitees: (n) => `The list can have at most ${n} email addresses.`,
    strangerInvitesPerDay: (n) =>
      `You can invite at most ${n} people a day whom you share no group with and who are not your contacts. Try again later, or invite fewer.`,
    namedInvitesPerDay: (n) => `You can invite at most ${n} people a day. Try again later, or invite fewer.`,
    placeOutsideDenmark: "The place must be in Denmark.",
    placeTwice: "Give either `lat` and `lng` or `near`, not both.",
    nearestNeedsPlace: "Sorting by distance needs a place: `lat` and `lng`, or `near`.",
    unplacedWithPlace: "`placed=false` cannot be combined with a place.",
    municipality: (name) => `${name} Municipality`,
  },
  kl: {
    toAfterFrom: "`to` `from`-imit kingusinnerussaaq.",
    // OSO-1283, not yet through a kl review round: Danish until it is.
    seriesUntil: "Ulloq killigititaasoq toqqaruk, ullup siulliup kingorna sivisunerpaamillu ukiumik ataatsimik sivisussusilik.",
    discussionHasFiles:
      "Oqallinneq filinik imaqarpoq. Allannguinerup pisussamit amerlanerusut takussaasunngortissavai - filit siulliullugit piikkit.",
    memberToSignUp: "Peqataasussatut nalunaarniaruit eqimattani pisoqarfiusuni ilaasortaasariaqarputit.",
    memberToDiscuss:
      "Eqimattaq pisoq pillugu oqalliffiusoq ilaassortaaffigigukku aatsaat allassinnaavutit.",
    noFilesInPublicDiscussion:
      "Pisussaq allanut matoqqasuuvoq oqallinnerli eqimattami tamanut ammasumiippoq. Filit uani kakkiunneqarsinnaanngillat.",
    noFilesInPublicDiscussionField:
      "Pisussap allanut matoqqasup oqallinnertaa eqimattamut tamamut kakkiunneqarsinnaanngilaq.",
    attachmentIsData: "Kakkiussamiittut paasissutissaapput, allagaanngitsut.",
    imageAsFile: "Asseq filitut kakkiunneqassaaq, allakkanut ilanngunnagu.",
    mentionedFileNotAttached:
      "Fili allakkani taamaallaat taaneqarsimasoq kakkiunneqarneq ajorpoq. " +
      "Immersugassakkut `attachments`-ikkut nassiuguk.",
    externalImage:
      "Najugaq Theta-p angusinnaanngilaa. Asseq ilannguguk " +
      "filitut `uploadId`-ia nassiullugu `attachments`-imi.",
    cannotEdit: "Pisussaq una allaffigisinnaanngilat.",
    groupsNotFound: "Eqimattaq ataaseq arlallilluunniit nassaassaanngillat.",
    activeMemberOfAll: "Eqimattanitamani ppisussamik ilisiffiusuni ilaasortatut peqataassaatit.",
    notIsoDate: "ulloq ISO 8601 malillugu allanneqassaaq",
    publicAndPrivate: "Pisussaq tamanut ammasuujutigaluni matoqqasuusinnaanngilaq.",
    // Unreviewed Greenlandic drafts (round 4): shown in Danish (klPending).
    groupsRequired: "Eqimattamik minnerpaamik ataatsimik toqqaagit, imaluunniit pisussaq eqimattaqanngitsoq pilersiguk.",
    grouplessShape:
      "Pisussaq eqimattaqanngitsoq linkeqartunut tamanut ammavoq. Matoqqasuusinnaanngilaq, uteqqiattuusinnaanngilaq, eqimattamillu aaqqissuussisoqarsinnaanani nalunaartunullu eqimattaqarsinnaanani.",
    listedNeedsGroupless: "Pisussaq eqimattaqanngitsoq kisimi Theta-mi takutinneqarsinnaavoq.",
    cannotRemoveAttendees: "Pisussami uani peqataasut peersinnaanngilatit.",
    cannotRemoveAuthor: "Pisussamik pilersitsisoq peerneqarsinnaanngilaq.",
    removedFromEvent: "Aaqqissuussisut pisussamit peerpaatsit.",
    openSignupNeedsPublic:
      "Ammasumik nalunaarneq pisussamut tamanut ammasumut taamaallaat atorsinnaavoq, eqimattami allagarsiussanik pisussanillu tamanut ammasunik akuersisumi.",
    signupGroupNeedsOpenSignup: "Nalunaartut nalunaarneq ammasuuppat taamaallaat eqimattamut ilaasortanngorsinnaapput.",
    signupGroupNotHost: "Eqimattaq pisussap eqimattaasa ilagisariaqarpaat.",
    pinOutsideDenmark: "Sumiiffik Danmarkimiissaaq.",
    locationUrlInvalid: "Sumiiffiup linkia nittartakkami allassimasuusariaqarpoq, assersuutigalugu albumklubben.dk iml. https://maps.app.goo.gl/…",
    faqTooMany: (n) => `Pisussaq apeqqutinik ${n} sinnerlugit imaqarsinnaanngilaq.`,
    faqQuestionRequired: "Apeqqutit tamarmik allassimasariaqarput.",
    faqAnswerRequired: "Apeqqutit tamarmik akineqartariaqarput.",
    cannotDelete: "Pisussaq una taamaatissinnaanngilat.",
    cannotManageEditors: "Pisussami uani aaqqissuisunik ilanngussisinnaanallu peersisinnaanngilatit.",
    cannotChangeGroups: "Pisussamik aaqqissuisup eqimattat sorliit taamaallaat pisoqarfiussarnersut allanngortisinnaavai.",
    editorNotMember: "Aaqqissuisoq pisussap eqimattaasa ilaannut ilaasortaasariaqarpoq.",
    editorNotAttendee: "Aaqqissuisoq peqataanerminik soqutiginninnerminilluunniit akisimasariaqarpoq.",
    hostGroupNotAdmin: "Eqimattap aqutsisuisa kisimik pisussap aaqqissuussisua allanngortissinnaavaat.",
    hostGroupLeaving: "Eqimattaq pisussamik aaqqissuussisuuvoq. Eqimattaq peertinnagu aaqqissuussisoq taarseruk.",
    approvalRequired:
      "Pisussaq qaaqqusissummik piumasaqarpoq. Peqataanissamut qinnuteqarit, aaqqissuussisullu aalajangiissapput.",
    requestDeclined: "Aaqqissuussisut peqataanissamut qinnuteqaatit itigartippaat.",
    requestNotNeeded: "Qaaqqusaavutit, toqqaannartumillu peqataasussatut nalunaarsinnaavutit.",
    requestNotOpen: "Pisussami matumani peqataanissamut qinnuteqarsinnaanngilatit.",
    cannotManageAttendance: "Pisussamut matumunnga nalunaarsimasunik aqutsisinnaanngilatit.",
    notInviteOnly: "Pisussaq qaaqqusissummik piumasaqanngilaq.",
    messageOnlyOnDecline: "Taamaallaat itigartitsinermi oqariartuut nassiunneqarsinnaavoq.",
    inviteeEmailInvalid: "E-mailip allassimanera atorsinnaanngilaq.",
    tooManyInvitees: (n) => `Allattorsimaffimmi e-mailit allassimaffii annerpaamik ${klNum(n, "-t", "-it")} ilaasinnaapput.`,
    // OSO-2342: unreviewed draft, shown in Danish (klPending).
    strangerInvitesPerDay: (n) =>
      `Ullormut annerpaamik inuit ${n} qaaqqusinnaavatit, eqimattami ataatsimiinngisatit attaveqarfiginngisatillu. Kingusinnerusukkut misileeqqikkit.`,
    namedInvitesPerDay: (n) => `Ullormut annerpaamik inuit ${n} qaaqqusinnaavatit. Kingusinnerusukkut misileeqqikkit.`,
    // OSO-2357, not yet through a kl review round: klPending, so readers get the Danish.
    placeOutsideDenmark: "Stedet skal ligge i Danmark.",
    placeTwice: "Angiv enten `lat` og `lng` eller `near`, ikke begge.",
    nearestNeedsPlace: "Sortering efter afstand kræver et sted: `lat` og `lng` eller `near`.",
    unplacedWithPlace: "`placed=false` kan ikke bruges sammen med et sted.",
    // The web's `municipality` (next-app/lib/i18n/messages/format.ts), word for word.
    municipality: (name) => (name === "København" ? "Københavnip kommunia" : `${name} Kommune`),
  },
  // Not yet through a kl review round: shown in Danish (OSO-1646).
  klPending: [
    "placeOutsideDenmark", "placeTwice", "nearestNeedsPlace", "unplacedWithPlace",
    "strangerInvitesPerDay", "namedInvitesPerDay",
  ],
});
