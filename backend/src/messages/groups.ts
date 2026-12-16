import { defineMessages, klCase } from "../lib/i18n.ts";

/** Groups, memberships, invitations, rules, bots and broadcasts. */
export default defineMessages({
  da: {
    /** OSO-1524 */
    followPublicOnly: "Du kan kun følge offentlige grupper.",
    followMember: "Du er medlem af gruppen og får allerede alt fra den.",
    /** OSO-1527: one open report per person per group. */
    groupReportDuplicate: "Du har allerede anmeldt gruppen. Thetas team kigger på det.",
    groupAlreadyClosed: "Gruppen er allerede lukket.",
    groupNotClosed: "Gruppen er ikke lukket.",
    groupParentClosed: "Overgruppen er også lukket. Genåbn den, så kommer denne gruppe med.",
    subgroupClosedByTheta: "En af gruppens undergrupper er lukket af Thetas team. Skriv til Theta, hvis gruppen skal slettes.",
    memberToPost: "Du skal være medlem af gruppen for at skrive et opslag.",
    groupNotFound: "Gruppen blev ikke fundet.",
    onlyParentAdminsCreateSubgroups:
      "Kun forældregruppens administratorer kan oprette undergrupper.",
    memberListsPerDay: (n: number) =>
      `Du har set ${n} medlemmer i gruppernes medlemslister i dag, som er det højeste antal. Prøv igen i morgen.`,
    listedGroupsPerDay: (n: number) =>
      `Du kan højst oprette ${n} offentlige eller private grupper i døgnet. Prøv igen senere.`,
    hiddenGroupsPerDay: (n: number) =>
      `Du kan højst oprette ${n} skjulte grupper i døgnet. Prøv igen senere.`,
    onlyAdminsChangeSettings: "Kun gruppens administratorer kan ændre indstillingerne.",
    onlyAdminsDelete: "Kun gruppens administratorer kan slette gruppen.",
    deleteSubgroupsFirst: "Slet eller flyt gruppens undergrupper, før du sletter gruppen.",
    unknownGroup: "Ukendt gruppe.",
    pinOutsideDenmark: "Nålen skal sidde i Danmark.",
    latLngTogether: "lat og lng skal angives sammen",
    locationFormat: "skal være på formen land|region|kommune|postnummer:<kode>",

    onlyAdminsBroadcast: "Kun gruppens administratorer kan sende masseopslag.",
    onlyParentGroupsBroadcast: "Kun en gruppe øverst i et træ kan masseposte.",
    audienceTopLevel: "Kun en undergruppe kan vælge, hvem den er for.",
    ancestorOrParent: "Brug enten ancestor eller parent, ikke begge.",
    notParentMemberFlip: (parent: string) =>
      `Du er ikke medlem af ${parent}, så du kan ikke gøre gruppen kun for dens medlemmer.`,
    moveNeedsBothAdmin: "Du skal være administrator af begge grupper.",
    theParentGroup: "overgruppen",
    detachNeedsPrivacy: "Vælg, om gruppen skal være offentlig, privat eller skjult.",
    personalLinkMembersOnly: "Undergrupper kun for medlemmer kan ikke anbefales i et personligt link.",
    chooseSubgroup: "Vælg mindst én undergruppe.",
    notSubgroups: "Ingen af de valgte grupper er undergrupper af denne gruppe.",

    onlyAdminsCreateBot: "Kun gruppens administratorer kan oprette en bot.",
    onlyAdminsEditBot: "Kun gruppens administratorer kan redigere botten.",
    onlyAdminsChangeBot: "Kun gruppens administratorer kan ændre botten.",

    onlyAdminsEditRules: "Kun gruppens administratorer kan redigere reglerne.",
    tooManyRules: (max: number) => `En gruppe kan højst have ${max} regler.`,

    bannedFromGroup: "Du er udelukket fra denne gruppe.",
    /** The app-store review account (drizzle/0112), refused a way into another group. */
    reviewAccountStaysInItsGroups: "Denne testkonto kan kun bruges i sine egne testgrupper.",
    /** OSO-1105. `until` is a formatted date and time ("22. oktober kl. 11.26"). */
    memberSuspended: (until: string) =>
      `Du er suspenderet fra at skrive i gruppen indtil ${until}.`,
    rejoinAfterSuspension: (until: string) =>
      `Du kan blive medlem igen, når din suspension udløber ${until}.`,
    cannotSuspendStaff:
      "Fjern rollen som moderator eller administrator, før du suspenderer.",
    suspendOnlyActive: "Kun aktive medlemmer kan suspenderes.",
    cannotPromoteSuspended:
      "Et suspenderet medlem kan ikke få en ny rolle, før suspensionen er ophævet.",
    notSuspended: "Medlemmet er ikke suspenderet.",
    onlyModeratorsFlagNotifications:
      "Kun gruppens moderatorer kan slå flag-notifikationer til.",
    cannotBanSelf: "Du kan ikke udelukke dig selv.",
    cannotExpelSelf: "Du kan ikke bortvise dig selv.",
    cannotChangeMembership: "Du har ikke rettigheder til at ændre dette medlemskab.",
    answerQuestion: "Spørgsmålet skal besvares.",
    answerAllQuestions: "Alle spørgsmål skal besvares.",

    noRightToInvite: "Du kan ikke invitere til denne gruppe.",
    userExpelled: "Denne person er bortvist fra gruppen. Kun en administrator kan invitere vedkommende igen.",
    tooManyInvitations: (max: number) =>
      `Du kan højst sende ${max} invitationer i timen. Grænsen er der, så ingen kan bruge Theta til at sende spam. Prøv igen om en time.`,
    emailOrPerson: "Angiv enten en e-mailadresse eller en person.",
    userBanned: "Denne bruger er udelukket fra gruppen.",
    userAlreadyMember: "Denne bruger er allerede medlem af gruppen.",
    userAlreadyInvited: "Der er allerede sendt en invitation til denne bruger.",
    emailAlreadyInvited: "Der er allerede sendt en invitation til denne e-mail.",
    // The launch page (OSO-1499).
    invalidInviteeEmail: (email: string) => `Ugyldig e-mailadresse: ${email}`,
    enterYourEmail: "Skriv din e-mailadresse.",
    groupCreationLinkInvalid: "Linket er brugt eller udløbet. Udfyld formularen igen for at oprette gruppen.",
    groupCreationCodeInvalid: "Koden passer ikke, eller den er udløbet. Tjek koden, eller få en ny.",
    invitationJustSent: "Invitationen blev lige sendt. Prøv igen om et øjeblik.",
    invitationForOtherEmail: "Invitationen er sendt til en anden e-mailadresse.",
    invitationUsed: "Invitationen er allerede brugt.",
    onlyAdminsGroupChat: "Kun gruppens administratorer kan slå gruppechatten til.",
    onlyAdminsDeleteGroupChat: "Kun gruppens administratorer kan slette gruppechatten.",
    groupChatInCall: "Der er et opkald i gruppechatten lige nu. Gruppechatten kan slettes, når det er slut.",
    /** Personal invitation links (OSO-454). */
    cannotInvite: "Du kan ikke invitere nye folk til Theta lige nu.",
    recommendOwnGroupsOnly: "Du kan kun anbefale grupper, du selv er medlem af.",
    descriptionTooLong: (n: number) => `Beskrivelsen kan højst være ${n.toLocaleString("da-DK")} tegn.`,
    /** OSO-594, a sidebar card under "Om". */
    sidebarCardTitleRequired: "Hvert kort skal have en titel.",
    sidebarCardBodyRequired: "Hvert kort skal have en tekst.",
    /** OSO-1510, an "Anbefalede grupper" card. */
    sidebarCardGroupsRequired: "Vælg mindst én gruppe til kortet.",
  },
  en: {
    followPublicOnly: "You can only follow public groups.",
    followMember: "You're a member of the group and already get everything from it.",
    groupReportDuplicate: "You've already reported this group. Theta's team is looking at it.",
    groupAlreadyClosed: "The group is already closed.",
    groupNotClosed: "The group isn't closed.",
    groupParentClosed: "Its parent group is closed too. Reopen that one, and this group comes back with it.",
    subgroupClosedByTheta: "One of the group's subgroups was closed by Theta's team. Write to Theta if the group should be deleted.",
    memberToPost: "You need to be a member of the group to write a post.",
    groupNotFound: "Group not found.",
    onlyParentAdminsCreateSubgroups:
      "Only the parent group's admins can create subgroups.",
    memberListsPerDay: (n) =>
      `You have seen ${n} members in groups' member lists today, which is the most allowed. Try again tomorrow.`,
    listedGroupsPerDay: (n) =>
      `You can create at most ${n} public or private groups a day. Try again later.`,
    hiddenGroupsPerDay: (n) =>
      `You can create at most ${n} hidden groups a day. Try again later.`,
    onlyAdminsChangeSettings: "Only the group's admins can change the settings.",
    onlyAdminsDelete: "Only the group's admins can delete the group.",
    deleteSubgroupsFirst: "Delete or move the group's subgroups before you delete the group.",
    unknownGroup: "Unknown group.",
    pinOutsideDenmark: "The pin must be in Denmark.",
    latLngTogether: "lat and lng must be given together",
    locationFormat: "must be in the format land|region|kommune|postnummer:<code>",

    onlyAdminsBroadcast: "Only the group's admins can send broadcasts.",
    onlyParentGroupsBroadcast: "Only a group at the top of a tree can send broadcasts.",
    audienceTopLevel: "Only a subgroup can choose who it is for.",
    ancestorOrParent: "Use either ancestor or parent, not both.",
    notParentMemberFlip: (parent: string) =>
      `You are not a member of ${parent}, so you cannot make the group members-only.`,
    moveNeedsBothAdmin: "You need to be an admin of both groups.",
    theParentGroup: "the parent group",
    detachNeedsPrivacy: "Choose whether the group is public, private or hidden.",
    personalLinkMembersOnly: "Members-only subgroups cannot be recommended in a personal link.",
    chooseSubgroup: "Choose at least one subgroup.",
    notSubgroups: "None of the chosen groups are subgroups of this group.",

    onlyAdminsCreateBot: "Only the group's admins can create a bot.",
    onlyAdminsEditBot: "Only the group's admins can edit the bot.",
    onlyAdminsChangeBot: "Only the group's admins can change the bot.",

    onlyAdminsEditRules: "Only the group's admins can edit the rules.",
    tooManyRules: (max) => `A group can have at most ${max} rules.`,

    bannedFromGroup: "You're banned from this group.",
    reviewAccountStaysInItsGroups: "This test account can only be used in its own test groups.",
    memberSuspended: (until: string) =>
      `You're suspended from posting in the group until ${until}.`,
    rejoinAfterSuspension: (until: string) =>
      `You can join again when your suspension ends on ${until}.`,
    cannotSuspendStaff: "Remove the moderator or admin role before suspending.",
    suspendOnlyActive: "Only active members can be suspended.",
    cannotPromoteSuspended:
      "A suspended member can't be given a new role until the suspension is lifted.",
    notSuspended: "The member isn't suspended.",
    onlyModeratorsFlagNotifications:
      "Only the group's moderators can switch on report notifications.",
    cannotBanSelf: "You can't ban yourself.",
    cannotExpelSelf: "You can't remove yourself.",
    cannotChangeMembership: "You don't have permission to change this membership.",
    answerQuestion: "This question needs an answer.",
    answerAllQuestions: "All questions need an answer.",

    noRightToInvite: "You can't invite people to this group.",
    userExpelled: "This person was removed from the group. Only an admin can invite them again.",
    tooManyInvitations: (max: number) =>
      `You can send at most ${max} invitations an hour. The limit is there so nobody can use Theta to send spam. Try again in an hour.`,
    emailOrPerson: "Provide either an email address or a person.",
    userBanned: "This user is banned from the group.",
    userAlreadyMember: "This user is already a member of the group.",
    userAlreadyInvited: "An invitation has already been sent to this user.",
    emailAlreadyInvited: "An invitation has already been sent to this email.",
    invalidInviteeEmail: (email) => `Invalid email address: ${email}`,
    enterYourEmail: "Enter your email address.",
    groupCreationLinkInvalid: "The link has been used or has expired. Fill in the form again to create the group.",
    groupCreationCodeInvalid: "The code is wrong or has expired. Check the code, or get a new one.",
    invitationJustSent: "The invitation was just sent. Try again in a moment.",
    invitationForOtherEmail: "The invitation was sent to a different email address.",
    invitationUsed: "The invitation has already been used.",
    onlyAdminsGroupChat: "Only the group's admins can turn on the group chat.",
    onlyAdminsDeleteGroupChat: "Only the group's admins can delete the group chat.",
    groupChatInCall: "There's a call in the group chat right now. The group chat can be deleted once it has ended.",
    cannotInvite: "You can't invite new people to Theta right now.",
    recommendOwnGroupsOnly: "You can only recommend groups you're a member of yourself.",
    descriptionTooLong: (n) => `The description can be at most ${n.toLocaleString("en-GB")} characters.`,
    sidebarCardTitleRequired: "Every card needs a title.",
    sidebarCardBodyRequired: "Every card needs some text.",
    sidebarCardGroupsRequired: "Pick at least one group for the card.",
  },
  kl: {
    followPublicOnly: "Taamaallaat eqimattat tamanut ammasut malinnaaffigisinnaavatit.",
    followMember: "Eqimattami ilaasortaareerputit tamaasalu pisareerlugit.",
    groupReportDuplicate: "Eqimattaq nalunaarutigereerpat. Theta-p sulisui misissuipput.",
    groupAlreadyClosed: "Gruppen er allerede lukket.",
    groupNotClosed: "Gruppen er ikke lukket.",
    groupParentClosed: "Overgruppen er også lukket. Genåbn den, så kommer denne gruppe med.",
    subgroupClosedByTheta: "En af gruppens undergrupper er lukket af Thetas team. Skriv til Theta, hvis gruppen skal slettes.",
    memberToPost: "Ilanngussillutit allanniaruit eqimattamut ilaasortaasiaqarputit.",
    groupNotFound: "Eqimattaq nassaarineqanngilaq.",
    onlyParentAdminsCreateSubgroups:
      "Angajoqqaat eqimmattaanni aqutsisut kisimik eqimmattat ataaniittunik pilersitsisinnaapput.",
    // Draft, not yet through a kl review round; klPending.
    memberListsPerDay: (n) =>
      `Ullumi eqimattat ilaasortaasa allattorsimaffiini ilaasortat ${n} takuvatit, tassaavoq annerpaaq. Aqagu misileeqqikkit.`,
    // Draft, not yet through a kl review round; klPending.
    listedGroupsPerDay: (n) =>
      `Ullormut annerpaamik eqimattat tamanut ammasut matoqqasulluunniit ${n} pilersissinnaavatit. Kingusinnerusukkut misileeqqikkina.`,
    hiddenGroupsPerDay: (n) =>
      `Ullormut annerpaamik eqimattat toqqortat ${n} pilersissinnaavatit. Kingusinnerusukkut misileeqqikkina.`,
    onlyAdminsChangeSettings: "Eqimattat aqutsisuisa kisimik inissiiffiit allanngortissinnaavaat.",
    onlyAdminsDelete: "Eqimattat aqutsisuisa kisimik eqimattat peersinnaavaat.",
    deleteSubgroupsFirst: "Eqimmatta peertinnagit eqimmattat ataaniittut piikkit nuutillugilluunniit.",
    unknownGroup: "Eqimattatq ilisimaneqanngitsoq.",
    pinOutsideDenmark: "Sumiiffik Danmarkimiissaaq.",
    latLngTogether: "lat aamma lng ataatsikkut allanneqassapput",
    locationFormat: "ima ilusilerneqassaaq: land|region|kommune|postnummer:<kodi>",

    onlyAdminsBroadcast: "Eqimattanut aqutsisut kisimik ataatsikkut nassiussisinnaapput.",
    onlyParentGroupsBroadcast: "Eqimattaq qullerpaaq kisimi ataatsikkut nassiussaqarsinnaavoq.",
    audienceTopLevel: "Eqimattat ataaniittut kisimik kikkunnut atuunnersut toqqarsinnaavaat.",
    ancestorOrParent: "ancestor imaluunniit parent ataaseq kisiat atoruk.",
    notParentMemberFlip: (parent: string) =>
      `${klCase(parent, "-mi", "-imi")} ilaasortaanngilatit, taamaammat eqimattaq ilaasortanut taamaallaat atuuttussanngortissinnaanngilat.`,
    moveNeedsBothAdmin: "Eqimattani marluusuni aqutsisuussaatit.",
    theParentGroup: "Eqimattaq pingaarneq",
    detachNeedsPrivacy: "Eqimattaq tamanut ammasuussanersoq, matoqqasuussanersoq toqqortaassanersorluunniit toqqaruk.",
    personalLinkMembersOnly: "Eqimattat ataaniittut ilaasortanut taamaallaat atuuttut linkimi nammineq pigisami innersuussutigineqarsinnaanngillat.",
    chooseSubgroup: "Eqimattat ataaniittut minnerpaamik ataatsit toqqakkit.",
    notSubgroups: "Eqimattat toqqakkat arlaannaalluunniit eqimattami uani eqimattat ataanniittuunngillat.",

    onlyAdminsCreateBot: "Eqimmattanut aqutsisut kisimik bottimik pilersitsisinnaapput.",
    onlyAdminsEditBot: "Eqimattat aqutsisuisa kisimik botti aaqqissorsinnaavaat.",
    onlyAdminsChangeBot: "Eqimattat aqutsisuisa kisimik botti allanngortissinnaavaat.",

    onlyAdminsEditRules: "Eqimattat aqutsisuisa kisimik malittarisassat aaqqissorsinnaavaat.",
    tooManyRules: (max) => `Eqimattat annerpaamik ${max}-inik sinnerlugit malittarisassaqarsinnaapput.`,

    bannedFromGroup: "Eqimattanut ukununnga ilaajunaarsitaavutit.",
    reviewAccountStaysInItsGroups: "Konto misiliut eqimattani nammineq misiliutigisani taamaallaat atorneqarsinnaavoq.",
    memberSuspended: (until: string) =>
      `${until} tikillugu eqimattami allanissamut tunuartitaavutit.`,
    rejoinAfterSuspension: (until: string) =>
      `Tunuartitaanerit ${until} atorunnaarpat ilaasortanngoqqissinnaavutit.`,
    cannotSuspendStaff:
      "Tunuartitsinnginninni nakkutilliisutut aqutsisutulluunniit atuuffia peeruk.",
    suspendOnlyActive: "Ilaasortat atuuttut kisimik tunuartinneqarsinnaapput.",
    cannotPromoteSuspended:
      "Ilaasortaq tunuartitaasoq tunuartitaanerata atorunnaarnissaata tungaanut atuuffimmik nutaamik tunineqarsinnaanngilaq.",
    notSuspended: "Ilaasortaq tunuartitaanngilaq.",
    onlyModeratorsFlagNotifications:
      "Eqimattat nakkutilliisui kisimik nalunaarutiginninniartunut ikitsinnaapput.",
    cannotBanSelf: "Imminut ilaajunnaarsissinnaanngilatit.",
    cannotExpelSelf: "Imminut peersissinnaanngilatit.",
    cannotChangeMembership: "Ilaasortaaffiup uuma allanngortinnissaanut pisinnaatitaanngilatit.",
    answerQuestion: "Apeqqut akineqassaaq.",
    answerAllQuestions: "Apeqqutit tamarmik akineqassapput.",

    noRightToInvite: "Eqimattamut uunga qaaqqusisinnaanngilatit.",
    userExpelled: "Inuk una eqimattamit peersinneqarsimavoq. Aqutsisup kisimi qaaqqoqqissinnaavaa.",
    tooManyInvitations: (max: number) =>
      `Nalunaaquttap akunneranut annerpaamik qaaqqusissutit ${max} nassiussinnaavatit. Killiliineq pissuteqarpoq Theta spam-inik nassiussinermut atorneqaqqunagu. Nalunaaquttap akunnera ataaseq qaangiuppat misileeqqigit.`,
    emailOrPerson: "E-mail imaluunniit inuk taaguk.",
    userBanned: "Atuisoq una eqimattamit anisitaanikuuvoq.",
    userAlreadyMember: "Atuisoq una eqimattani ilaasortaareerpoq.",
    userAlreadyInvited: "Atuisumut uunga qaaqqusissut nassiunneqareerpoq.",
    emailAlreadyInvited: "E-mailimut uunga qaaqqusissut nassiunneqareerpoq.",
    // OSO-1499, drafted 2026-11-12; owed a review round.
    invalidInviteeEmail: (email) => `E-mail atorsinnaanngitsoq: ${email}`,
    enterYourEmail: "E-mailit allaguk.",
    groupCreationLinkInvalid: "Linki atorneqareerpoq imaluunniit atorunnaareerpoq. Eqimattaq pilersinniarukku immersugassaq immersoqqiguk.",
    groupCreationCodeInvalid: "Kodi kukkusuuvoq atorunnaarsimalluniluunniit. Kodi misissoruk nutaamilluunniit piniarit.",
    invitationJustSent: "Qaaqqusissut nassiunneqaqqammerpoq. Utaqqilaarliarlutit misileeqqigit.",
    invitationForOtherEmail: "Qaaqqusissut e-mailimut allamut nassiunneqarpoq.",
    invitationUsed: "Qaaqqusissut atorneqareerpoq.",
    // Not yet translated (group chat; review: OSO-1031) — English until it is.
    onlyAdminsGroupChat: "Eqimattami aqutsisut kisimik eqimattani oqallinneq qamissinnaavaat.",
    // Drafts for the translator (OSO-1693); klPending, so readers get the Danish.
    onlyAdminsDeleteGroupChat: "Eqimattap aqutsisuisa kisimik eqimattami oqaloqatigiinneq peersinnaavaat.",
    groupChatInCall: "Maannakkut eqimattami oqaloqatigiinnermi sianertoqarpoq. Naammassippat eqimattami oqaloqatigiinneq peerneqarsinnaavoq.",
    cannotInvite: "Maannakkut Theta-mut inunnik nutaanik qaaqqusisinnaanngilatit.",
    recommendOwnGroupsOnly: "Eqimattat nammineq ilaasortaaffigisatit kisiisa inassutigisinnaavatit.",
    descriptionTooLong: (n) => `Nassuiaat naqinnernik ${n} sinnerlugit imaqarsinnaanngilaq.`,
    // Not yet through a kl review round (OSO-594).
    sidebarCardTitleRequired: "Allagartat tamarmik taaguuteqassapput.",
    sidebarCardBodyRequired: "Allagartat tamarmik allassimasoqartussaapput.",
    // Draft, not yet through a kl review round (OSO-1510).
    sidebarCardGroupsRequired: "Allagartamut eqimattamik ikinnerpaamik ataatsimik toqqaagit.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "groupAlreadyClosed", "groupNotClosed", "groupParentClosed", "subgroupClosedByTheta",
    "ancestorOrParent", "groupChatInCall", "hiddenGroupsPerDay", "latLngTogether",
    "listedGroupsPerDay", "memberListsPerDay", "noRightToInvite", "onlyAdminsDeleteGroupChat", "tooManyInvitations",
    "userExpelled",
  ],
});
