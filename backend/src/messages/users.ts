import { defineMessages } from "../lib/i18n.ts";

/** People, profiles, blocks, account deletion, data exports, notification settings and search. */
export default defineMessages({
  da: {
    inGroupOrMessageable: "Angiv enten inGroup eller messageableBy.",
    cannotBlockSelf: "Du kan ikke blokere dig selv.",
    soleGroupAdmin: (names: string) =>
      `Du er den eneste administrator af ${names}. Gør en anden til ` +
      "administrator, eller bekræft, at grupperne skal slettes sammen med din konto.",
    soleAdminGroupHasSubGroups: (names: string) =>
      `Undergrupperne af ${names} bliver ikke slettet med din konto. Slet eller flyt ` +
      "dem, eller gør en anden til administrator, før du sletter din konto.",
    lastSiteAdmin:
      "Du er den sidste administrator af Theta. Gør en anden til " +
      "administrator, før du sletter din konto.",
    invalidLocation: "Ugyldig stedangivelse.",
    invalidLink: "Skriv en webadresse, fx eksempel.dk.",
    linkTooLong: (n: number) => `Adressen er for lang (højst ${n} tegn).`,
    tooManyLinks: (n: number) => `Du kan højst have ${n} links.`,

    exportAlreadyOrdered: "Du har allerede bestilt en eksport. Du får en mail, når den er klar.",
    exportNotStarted: "Eksporten kunne ikke startes. Prøv igen om lidt.",
    exportGone: "Eksporten er ikke længere tilgængelig. Bestil en ny.",

    unknownTimezone: "Ukendt tidszone.",
    timezoneHint: "Brug et IANA-tidszonenavn serveren kender, fx Europe/Copenhagen.",
    notGroupMember: "Du er ikke medlem af gruppen.",

    searchTypesEmpty: "Angiv mindst én type, eller udelad parameteren.",
    searchUnknownType: (type: string) => `Ukendt type: ${type}.`,
    searchPerTypeNoCursor: "perType giver én side og kan ikke bladres med cursor.",
    nameChangeUsed:
      "Du har brugt dit gratis navneskift. Skriv til support@theta.dk, hvis du har brug for at skifte navn igen.",
    nameIsVerified:
      "Dit navn er bekræftet. Du skifter det ved at vælge andre dele af dit navn under Indstillinger › Verificering, eller ved at slå Bekræftet navn fra.",
    verifiedNameNotOn: "Bekræftet navn er ikke slået til.",
    verifiedNameBadPick: "Behold mindst to ord af dit navn, i den rækkefølge de står.",
    verifiedNameOneWord: "Dit navn har kun ét ord. Der skal være mindst to at vælge imellem.",
    verifiedNameExpired: "Det tog for lang tid. Bekræft med MitID igen.",
    verifiedNameOtherMitid: "Brug den MitID, din konto er verificeret med.",
    verifiedNameNotMitidVerified: "Din konto skal være verificeret med MitID først.",
    verifiedNameProtected:
      "Du har navne- og adressebeskyttelse, så MitID sender ikke dit navn. Du kan ikke slå Bekræftet navn til med MitID.",
    verifiedNameNoName: "MitID sendte ikke dit navn. Prøv igen om lidt.",
    verifiedNameNotThetaVerified: "Kontoen er ikke verificeret af Theta. Et navn fra MitID slår personen selv til.",
    verifiedNameLegalNameInvalid: "Skriv det fulde navn, som det står på legitimationen, med mindst to ord.",
    nameUndoGone: "Linket er brugt eller udløbet.",
    nameUndoNotConfirmedWords:
      "Dit gamle navn kan ikke sættes tilbage, mens Bekræftet navn er slået til, for det er ikke en del af dit bekræftede navn. Du kan vælge andre dele af dit navn under Indstillinger › Verificering.",
    /** Kontakter (OSO-2339): the sender's own 200 outstanding requests (D6). */
    tooManyContactRequests: "Du har mange ubesvarede anmodninger. Træk nogle tilbage, før du sender flere.",
    cannotContactSelf: "Du kan ikke tilføje dig selv som kontakt.",
  },
  en: {
    inGroupOrMessageable: "Provide either inGroup or messageableBy.",
    cannotBlockSelf: "You can't block yourself.",
    soleGroupAdmin: (names) =>
      `You're the only admin of ${names}. Make someone else an ` +
      "admin, or confirm that the groups should be deleted along with your account.",
    soleAdminGroupHasSubGroups: (names) =>
      `The subgroups of ${names} aren't deleted with your account. Delete or move ` +
      "them, or make someone else an admin, before you delete your account.",
    lastSiteAdmin:
      "You're the last admin of Theta. Make someone else an " +
      "admin before you delete your account.",
    invalidLocation: "Invalid location.",
    invalidLink: "Enter a web address, e.g. example.com.",
    linkTooLong: (n) => `The address is too long (at most ${n} characters).`,
    tooManyLinks: (n) => `You can have at most ${n} links.`,

    exportAlreadyOrdered: "You've already requested an export. You'll get an email when it's ready.",
    exportNotStarted: "The export couldn't be started. Try again in a moment.",
    exportGone: "The export is no longer available. Request a new one.",

    unknownTimezone: "Unknown time zone.",
    timezoneHint: "Use an IANA time zone name the server knows, e.g. Europe/Copenhagen.",
    notGroupMember: "You're not a member of the group.",

    searchTypesEmpty: "Provide at least one type, or leave the parameter out.",
    searchUnknownType: (type) => `Unknown type: ${type}.`,
    searchPerTypeNoCursor: "perType returns a single page and cannot be paged with a cursor.",
    nameChangeUsed:
      "You have used your free name change. Write to support@theta.dk if you need to change your name again.",
    nameIsVerified:
      "Your name is confirmed. You change it by picking other parts of your name under Settings › Verification, or by turning Confirmed name off.",
    verifiedNameNotOn: "Confirmed name is not turned on.",
    verifiedNameBadPick: "Keep at least two words of your name, in their order.",
    verifiedNameOneWord: "Your name has only one word. There must be at least two to pick from.",
    verifiedNameExpired: "That took too long. Confirm with MitID again.",
    verifiedNameOtherMitid: "Use the MitID your account is verified with.",
    verifiedNameNotMitidVerified: "Your account must be verified with MitID first.",
    verifiedNameProtected:
      "You have name and address protection, so MitID does not send your name. You can't turn on Confirmed name with MitID.",
    verifiedNameNoName: "MitID did not send your name. Try again in a moment.",
    verifiedNameNotThetaVerified: "The account is not verified by Theta. A name from MitID is turned on by the person themself.",
    verifiedNameLegalNameInvalid: "Enter the full name as it is on the ID, with at least two words.",
    nameUndoGone: "The link has been used or has expired.",
    nameUndoNotConfirmedWords:
      "Your old name can't be put back while Confirmed name is on, because it is not part of your confirmed name. You can pick other parts of your name under Settings › Verification.",
    tooManyContactRequests: "You have many unanswered requests. Withdraw some before you send more.",
    cannotContactSelf: "You can't add yourself as a contact.",
  },
  kl: {
    inGroupOrMessageable: "inGroup imaluunniit messageableBy taaguk.",
    cannotBlockSelf: "Imminut assersorsinnaanngilatit.",
    soleGroupAdmin: (names) =>
      `Uani aqutsisuuvutit kisivit: ${names}. Alla aqutsisunngortiguk, ` +
      "imaluunniit eqimattat kontutit peerneqarneranut ilanngullugit peerneqassasut uppernarsaruk.",
    soleAdminGroupHasSubGroups: (names) =>
      `Eqimattat ${names} ataaniittut kontutit peerneqarneranut ilanngullugit ` +
      "peerneqassanngillat. Kontot peertinnagu piikkit nuutikkilluunniit, imaluunniit alla aqutsisunngortiguk.",
    lastSiteAdmin:
      "Theta-mi aqutsisuuvutit kingulleq. Kontot peertinnagu alla " +
      "aqutsisunngortiguk.",
    invalidLocation: "Inissiiffik atorsinnaanngitsoq.",
    invalidLink: "Nittartakkap sumiiffia allaguk, assersuutigalugu assersuut.dk.",
    linkTooLong: (n) => `Sumiiffia takivallaarpoq (naqinnerit ${n} amerlanerpaamik).`,
    tooManyLinks: (n) => `Linkit ${n} sinnerlugit pisinnaanngilatit.`,

    exportAlreadyOrdered: "Zip-filimik qinnuteqareerputit. Piareerpat e-mailimik pissaatit.",
    exportNotStarted: "Zip-fili piniarneqarsinnaanngilaq. Erniinnaq misileeqqikkina.",
    exportGone: "Zip-fili atorsinnaajunnaarpoq. Nutaamik piniarit.",

    unknownTimezone: "Nalunaaqutaqatigiissut ilisimaneqanngitsoq.",
    timezoneHint: "Nalunaaqutaqatigiissutsip atia IANA-mit serverip ilisimasaa atoruk, ass. Europe/Copenhagen.",
    notGroupMember: "Eqimattami ilaasortaanngilatit.",

    searchTypesEmpty: "Suussuseq minnerpaamik ataaseq taaguk, imaluunniit uuttuut ilanngunnagu.",
    searchUnknownType: (type) => `Suussuseq ilisimaneqanngitsoq: ${type}.`,
    searchPerTypeNoCursor: "perType quppernermik ataatsimik tunniussivoq, cursor atorlugu qupperneqarsinnaanngilaq.",
    nameChangeUsed:
      "Du har brugt dit gratis navneskift. Skriv til support@theta.dk, hvis du har brug for at skifte navn igen.",
    nameIsVerified:
      "Dit navn er bekræftet. Du skifter det ved at vælge andre dele af dit navn under Indstillinger › Verificering, eller ved at slå Bekræftet navn fra.",
    verifiedNameNotOn: "Bekræftet navn er ikke slået til.",
    verifiedNameBadPick: "Behold mindst to ord af dit navn, i den rækkefølge de står.",
    verifiedNameOneWord: "Dit navn har kun ét ord. Der skal være mindst to at vælge imellem.",
    verifiedNameExpired: "Det tog for lang tid. Bekræft med MitID igen.",
    verifiedNameOtherMitid: "Brug den MitID, din konto er verificeret med.",
    verifiedNameNotMitidVerified: "Din konto skal være verificeret med MitID først.",
    verifiedNameProtected:
      "Du har navne- og adressebeskyttelse, så MitID sender ikke dit navn. Du kan ikke slå Bekræftet navn til med MitID.",
    verifiedNameNoName: "MitID sendte ikke dit navn. Prøv igen om lidt.",
    verifiedNameNotThetaVerified: "Kontoen er ikke verificeret af Theta. Et navn fra MitID slår personen selv til.",
    verifiedNameLegalNameInvalid: "Skriv det fulde navn, som det står på legitimationen, med mindst to ord.",
    nameUndoGone: "Linket er brugt eller udløbet.",
    nameUndoNotConfirmedWords:
      "Dit gamle navn kan ikke sættes tilbage, mens Bekræftet navn er slået til, for det er ikke en del af dit bekræftede navn. Du kan vælge andre dele af dit navn under Indstillinger › Verificering.",
    // Unreviewed draft (OSO-2339), shown in Danish until a speaker has read it.
    tooManyContactRequests: "Qinnutigisatit akineqanngitsut amerlavallaarput. Allanik nassitsinnginnerit ilaat utertikkit.",
    cannotContactSelf: "Imminut attaveqarfittut ilanngussinnaanngilatit.",
  },
  // Greenlandic not yet reviewed: shown in Danish.
  klPending: [
    "nameIsVerified", "verifiedNameNotOn", "verifiedNameBadPick", "verifiedNameOneWord", "verifiedNameExpired", "verifiedNameOtherMitid", "verifiedNameNotMitidVerified", "verifiedNameNoName", "verifiedNameProtected", "verifiedNameNotThetaVerified", "verifiedNameLegalNameInvalid",
    "nameChangeUsed", "soleGroupAdmin", "soleAdminGroupHasSubGroups", "nameUndoGone", "nameUndoNotConfirmedWords",
    "tooManyContactRequests", "cannotContactSelf"],
});
