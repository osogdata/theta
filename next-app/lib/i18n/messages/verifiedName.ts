import { defineMessages } from "../core";

/**
 * The two badges a verified person can wear, and "Bekræftet navn" in
 * Indstillinger › Verificering:
 *  - "Bekræftet person" (tier 1): a real person stands behind the profile,
 *    verified with MitID or by Theta;
 *  - "Navn bekræftet" (tier 2): the shown name is part of the person's legal
 *    name, from MitID or read off an ID by Theta. The small blue check
 *    beside a name, and a pill on the profile and the hover card.
 *
 * THE SAME PROMISES AS THE APP'S: reword one, reword the other.
 */
export default defineMessages({
  da: {
    // The badges
    verifiedPerson: "Bekræftet person",
    verifiedWithMitid: "Bekræftet med MitID",
    verifiedByTheta: "Bekræftet af Theta i et videomøde",
    personPromise: "Theta har tjekket, at der står en rigtig person på 18 år eller mere bag profilen, og at personen kun har én bekræftet konto. Det betyder ikke, at navnet er tjekket, eller at Theta ved, hvem personen er.",
    nameConfirmed: "Navn bekræftet",
    /** After a name, read out as part of it: "Arne Kristensen, navn bekræftet". */
    nameConfirmedSpoken: ", navn bekræftet",
    namePromise:
      "Navnet er tjekket mod MitID eller legitimation. Det viste navn er en del af personens fulde navn.",
    nameSourceMitid: "Navnet er bekræftet med MitID.",
    nameSourceTheta: "Navnet er bekræftet af Theta ud fra legitimation.",
    readMore: "Læs mere",
    aboutVerifiedPerson: "Om Bekræftet person",
    aboutNameConfirmed: "Om Navn bekræftet",

    // Settings: Bekræftet navn
    heading: "Bekræftet navn",
    offIntro:
      "Med Bekræftet navn står der et lille blåt flueben ved dit navn. Det viser andre, at dit navn er en del af dit rigtige, fulde navn fra MitID.",
    turnOn: "Verificér dig med navn",
    thetaOff:
      "Theta kan bekræfte dit navn ud fra din legitimation. Skriv til admin@theta.dk, eller spørg ved dit næste møde med Theta.",
    pickerIntro: "Fjern de dele af dit fulde navn, du ikke vil vise. Det sidste ord, du beholder, er dit efternavn.",
    pickerWords: "Dit fulde navn",
    pickerRemove: (word: string) => `Fjern ${word}`,
    pickerAdd: (word: string) => `Vis ${word} igen`,
    pickerMinimum: "Du skal beholde mindst to ord.",
    pickerLastName: (word: string) => `Efternavn: ${word}`,
    pickerPreview: "Dit navn bliver vist sådan:",
    save: "Gem",
    saving: "Gemmer…",
    cancel: "Annuller",
    onIntro: "Det blå flueben står ved dit navn overalt på Theta.",
    onHeadingMitid: "Verificeret navn fra MitID",
    usedTitle: "Du har brugt dit gratis navneskift",
    usedBody: "Skriv til support@theta.dk, hvis du har brug for at skifte navn igen.",
    legalName: "Fulde navn",
    shownName: "Vist navn",
    change: "Skift viste navn",
    turnOff: "Slå fra",
    turningOff: "Slår fra…",
    turnOffTitle: "Slå Bekræftet navn fra?",
    turnOffBody:
      "Dit navn bliver almindelig tekst igen, som du selv skriver. Det koster ikke dit navneskift.",
    reverify: "Har du skiftet navn? Bekræft med MitID igen",
    sameLegalName: "Dit navn i MitID er det samme som før.",
    newLegalName: "Dit navn i MitID er ændret. Vælg, hvilke dele af det nye navn der skal vises. Det koster ikke dit navneskift.",
    nameChangeOnce: "Du kan skifte navn én gang. Vi sender en mail, så du kan fortryde, hvis det ikke var dig.",
    nameChangeUsed: "Du har brugt dit gratis navneskift. Skriv til support@theta.dk, hvis du har brug for at skifte navn igen.",
    failed: "Det lykkedes ikke. Prøv igen.",
    saved: "Dit viste navn er gemt.",

    // /verificer, when MitID was started for the name
    fetching: "Henter dit navn fra MitID…",
    backToSettings: "Tilbage til indstillinger",

    // The profile editor, while the name is confirmed
    nameLockedVerified: "Dit navn er bekræftet, så du skifter det under",
    nameLockedVerifiedLink: "Bekræftet navn",
    skip: "Spring over",
    pickAfterVerify: "Vælg nu, hvilke dele af dit navn fra MitID der skal vises. Du kan også springe over; så gemmer vi ikke dit navn.",
    noNameOffer: "Du er verificeret, men vi kunne ikke hente dit navn fra MitID. Du kan prøve igen under Indstillinger.",
    noNameOfferProtected: "Du er verificeret. Du har navne- og adressebeskyttelse, så MitID sender ikke dit navn, og Bekræftet navn kan ikke slås til med MitID.",
  },
  en: {
    verifiedPerson: "Confirmed person",
    verifiedWithMitid: "Confirmed with MitID",
    verifiedByTheta: "Confirmed by Theta in a video meeting",
    personPromise: "Theta has checked that a real person aged 18 or over is behind this profile, and that they have only one confirmed account. It doesn't mean the name has been checked, or that Theta knows who the person is.",
    nameConfirmed: "Name confirmed",
    nameConfirmedSpoken: ", name confirmed",
    namePromise:
      "The name has been checked against MitID or an ID. The name shown is part of the person's full legal name.",
    nameSourceMitid: "The name was confirmed with MitID.",
    nameSourceTheta: "The name was confirmed by Theta from an ID.",
    readMore: "Read more",
    aboutVerifiedPerson: "About Confirmed person",
    aboutNameConfirmed: "About Name confirmed",

    heading: "Confirmed name",
    offIntro:
      "With a confirmed name, a small blue check appears by your name. It shows others that your name is part of your real, full name from MitID.",
    turnOn: "Verify with your name",
    thetaOff:
      "Theta can confirm your name from your ID. Write to admin@theta.dk, or ask at your next meeting with Theta.",
    pickerIntro: "Remove the parts of your full name you don't want to show. The last word you keep is your last name.",
    pickerWords: "Your full name",
    pickerRemove: (word: string) => `Remove ${word}`,
    pickerAdd: (word: string) => `Show ${word} again`,
    pickerMinimum: "You must keep at least two words.",
    pickerLastName: (word: string) => `Last name: ${word}`,
    pickerPreview: "Your name will be shown as:",
    save: "Save",
    saving: "Saving…",
    cancel: "Cancel",
    onIntro: "The blue check appears by your name everywhere on Theta.",
    onHeadingMitid: "Confirmed name from MitID",
    usedTitle: "You have used your free name change",
    usedBody: "Write to support@theta.dk if you need to change your name again.",
    legalName: "Full name",
    shownName: "Shown name",
    change: "Change shown name",
    turnOff: "Turn off",
    turningOff: "Turning off…",
    turnOffTitle: "Turn off confirmed name?",
    turnOffBody:
      "Your name becomes ordinary text again, which you write yourself. It doesn't use your name change.",
    reverify: "Changed your name? Confirm with MitID again",
    sameLegalName: "Your name in MitID is the same as before.",
    newLegalName: "Your name in MitID has changed. Choose which parts of the new name to show. It doesn't use your name change.",
    nameChangeOnce: "You can change your name once. We'll send you an email so you can undo it if it wasn't you.",
    nameChangeUsed: "You have used your free name change. Write to support@theta.dk if you need to change your name again.",
    failed: "That didn't work. Please try again.",
    saved: "Your shown name is saved.",

    fetching: "Getting your name from MitID…",
    backToSettings: "Back to settings",

    nameLockedVerified: "Your name is confirmed, so you change it under",
    nameLockedVerifiedLink: "Confirmed name",
    skip: "Skip",
    pickAfterVerify: "Now choose which parts of your name from MitID to show. You can also skip; then we don't keep your name.",
    noNameOffer: "You're verified, but we couldn't get your name from MitID. You can try again under Settings.",
    noNameOfferProtected: "You're verified. You have name and address protection, so MitID doesn't send your name, and Confirmed name can't be turned on with MitID.",
  },
  kl: {
    verifiedPerson: "Bekræftet person",
    verifiedWithMitid: "Bekræftet med MitID",
    verifiedByTheta: "Bekræftet af Theta i et videomøde",
    personPromise: "Theta har tjekket, at der står en rigtig person på 18 år eller mere bag profilen, og at personen kun har én bekræftet konto. Det betyder ikke, at navnet er tjekket, eller at Theta ved, hvem personen er.",
    nameConfirmed: "Navn bekræftet",
    /** After a name, read out as part of it: "Arne Kristensen, navn bekræftet". */
    nameConfirmedSpoken: ", navn bekræftet",
    namePromise:
      "Navnet er tjekket mod MitID eller legitimation. Det viste navn er en del af personens fulde navn.",
    nameSourceMitid: "Navnet er bekræftet med MitID.",
    nameSourceTheta: "Navnet er bekræftet af Theta ud fra legitimation.",
    readMore: "Læs mere",
    aboutVerifiedPerson: "Om Bekræftet person",
    aboutNameConfirmed: "Om Navn bekræftet",

    heading: "Bekræftet navn",
    offIntro:
      "Med Bekræftet navn står der et lille blåt flueben ved dit navn. Det viser andre, at dit navn er en del af dit rigtige, fulde navn fra MitID.",
    turnOn: "Verificér dig med navn",
    thetaOff:
      "Theta kan bekræfte dit navn ud fra din legitimation. Skriv til admin@theta.dk, eller spørg ved dit næste møde med Theta.",
    pickerIntro: "Fjern de dele af dit fulde navn, du ikke vil vise. Det sidste ord, du beholder, er dit efternavn.",
    pickerWords: "Dit fulde navn",
    pickerRemove: (word: string) => `Fjern ${word}`,
    pickerAdd: (word: string) => `Vis ${word} igen`,
    pickerMinimum: "Du skal beholde mindst to ord.",
    pickerLastName: (word: string) => `Efternavn: ${word}`,
    pickerPreview: "Dit navn bliver vist sådan:",
    save: "Gem",
    saving: "Gemmer…",
    cancel: "Annuller",
    onIntro: "Det blå flueben står ved dit navn overalt på Theta.",
    onHeadingMitid: "Verificeret navn fra MitID",
    usedTitle: "Du har brugt dit gratis navneskift",
    usedBody: "Skriv til support@theta.dk, hvis du har brug for at skifte navn igen.",
    legalName: "Fulde navn",
    shownName: "Vist navn",
    change: "Skift viste navn",
    turnOff: "Slå fra",
    turningOff: "Slår fra…",
    turnOffTitle: "Slå Bekræftet navn fra?",
    turnOffBody:
      "Dit navn bliver almindelig tekst igen, som du selv skriver. Det koster ikke dit navneskift.",
    reverify: "Har du skiftet navn? Bekræft med MitID igen",
    sameLegalName: "Dit navn i MitID er det samme som før.",
    newLegalName: "Dit navn i MitID er ændret. Vælg, hvilke dele af det nye navn der skal vises. Det koster ikke dit navneskift.",
    nameChangeOnce: "Du kan skifte navn én gang. Vi sender en mail, så du kan fortryde, hvis det ikke var dig.",
    nameChangeUsed: "Du har brugt dit gratis navneskift. Skriv til support@theta.dk, hvis du har brug for at skifte navn igen.",
    failed: "Det lykkedes ikke. Prøv igen.",
    saved: "Dit viste navn er gemt.",

    fetching: "Henter dit navn fra MitID…",
    backToSettings: "Tilbage til indstillinger",

    nameLockedVerified: "Dit navn er bekræftet, så du skifter det under",
    nameLockedVerifiedLink: "Bekræftet navn",
    skip: "Spring over",
    pickAfterVerify: "Vælg nu, hvilke dele af dit navn fra MitID der skal vises. Du kan også springe over; så gemmer vi ikke dit navn.",
    noNameOffer: "Du er verificeret, men vi kunne ikke hente dit navn fra MitID. Du kan prøve igen under Indstillinger.",
    noNameOfferProtected: "Du er verificeret. Du har navne- og adressebeskyttelse, så MitID sender ikke dit navn, og Bekræftet navn kan ikke slås til med MitID.",
  },
  klPending: [
    "onHeadingMitid", "usedTitle", "usedBody",
    "verifiedPerson", "verifiedWithMitid", "verifiedByTheta", "personPromise", "nameConfirmed", "nameConfirmedSpoken", "namePromise",
    "nameSourceMitid", "nameSourceTheta", "readMore", "aboutVerifiedPerson", "aboutNameConfirmed",
    "heading", "offIntro", "turnOn", "thetaOff", "pickerIntro", "pickerWords", "pickerRemove", "pickerAdd", "pickerMinimum", "pickerLastName", "pickerPreview",
    "save", "saving", "cancel", "onIntro", "legalName", "shownName", "change", "turnOff", "turningOff",
    "turnOffTitle", "turnOffBody", "failed", "saved", "fetching", "backToSettings", "nameLockedVerified",
    "nameLockedVerifiedLink", "skip", "pickAfterVerify", "noNameOffer", "noNameOfferProtected",
    "reverify", "sameLegalName", "newLegalName", "nameChangeOnce", "nameChangeUsed",
  ],
});
