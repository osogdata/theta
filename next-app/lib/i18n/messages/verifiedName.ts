import { defineMessages } from "../core";

/**
 * The two badges a verified person can wear, and "Bekræftet navn" in
 * Indstillinger › Verificering:
 *  - "Verificeret person" (tier 1): a real person stands behind the profile,
 *    verified with MitID or by Theta;
 *  - "Navn bekræftet" (tier 2): the shown name is part of the person's legal
 *    name, from MitID or read off an ID by Theta. The small blue ID card
 *    beside a name, and a pill on the profile and the hover card.
 *
 * THE SAME PROMISES AS THE APP'S: reword one, reword the other.
 */
export default defineMessages({
  da: {
    // The badges
    verifiedPerson: "Verificeret person",
    verifiedWithMitid: "Verificeret med MitID",
    verifiedByTheta: "Verificeret af Theta",
    personPromise: "Theta har tjekket, at der står en rigtig person bag profilen.",
    nameConfirmed: "Navn bekræftet",
    /** After a name, read out as part of it: "Arne Kristensen, navn bekræftet". */
    nameConfirmedSpoken: ", navn bekræftet",
    namePromise:
      "Navnet er tjekket mod MitID eller legitimation. Det viste navn er en del af personens fulde navn.",
    nameSourceMitid: "Navnet er bekræftet med MitID.",
    nameSourceTheta: "Navnet er bekræftet af Theta ud fra legitimation.",
    fullName: (name: string) => `Fulde navn: ${name}`,
    readMore: "Læs mere",
    aboutVerifiedPerson: "Om Verificeret person",
    aboutNameConfirmed: "Om Navn bekræftet",

    // Settings: Bekræftet navn
    heading: "Bekræftet navn",
    offIntro:
      "Med Bekræftet navn står der et lille blåt id-kort ved dit navn. Det viser andre, at dit navn er en del af dit rigtige, fulde navn fra MitID.",
    turnOn: "Vis bekræftet navn",
    thetaOff:
      "Theta kan bekræfte dit navn ud fra din legitimation. Skriv til admin@theta.dk, eller spørg ved dit næste møde med Theta.",
    pickerIntro: "Vælg, hvilke dele af dit fulde navn der skal vises.",
    pickerFirst: "Fornavn",
    pickerLast: "Efternavn",
    pickerPreview: "Dit navn bliver vist sådan:",
    save: "Gem",
    saving: "Gemmer…",
    cancel: "Annuller",
    onIntro: "Dit navn er bekræftet. Det blå id-kort står ved dit navn overalt på Theta.",
    legalName: "Fulde navn",
    shownName: "Vist navn",
    change: "Skift viste navn",
    turnOff: "Slå fra",
    turningOff: "Slår fra…",
    turnOffTitle: "Slå Bekræftet navn fra?",
    turnOffBody:
      "Dit navn bliver almindelig tekst igen, som du selv skriver. Men du kan ikke ændre det de næste 30 dage.",
    failed: "Det lykkedes ikke. Prøv igen.",
    saved: "Dit viste navn er gemt.",

    // /verificer, when MitID was started for the name
    fetching: "Henter dit navn fra MitID…",
    backToSettings: "Tilbage til indstillinger",

    // The profile editor, while the name is confirmed
    nameLockedVerified: "Dit navn er bekræftet, så du skifter det under",
    nameLockedVerifiedLink: "Bekræftet navn",
  },
  en: {
    verifiedPerson: "Verified person",
    verifiedWithMitid: "Verified with MitID",
    verifiedByTheta: "Verified by Theta",
    personPromise: "Theta has checked that a real person stands behind the profile.",
    nameConfirmed: "Name confirmed",
    nameConfirmedSpoken: ", name confirmed",
    namePromise:
      "The name has been checked against MitID or an ID. The name shown is part of the person's full legal name.",
    nameSourceMitid: "The name was confirmed with MitID.",
    nameSourceTheta: "The name was confirmed by Theta from an ID.",
    fullName: (name: string) => `Full name: ${name}`,
    readMore: "Read more",
    aboutVerifiedPerson: "About Verified person",
    aboutNameConfirmed: "About Name confirmed",

    heading: "Confirmed name",
    offIntro:
      "With a confirmed name, a small blue ID card appears by your name. It shows others that your name is part of your real, full name from MitID.",
    turnOn: "Show confirmed name",
    thetaOff:
      "Theta can confirm your name from your ID. Write to admin@theta.dk, or ask at your next meeting with Theta.",
    pickerIntro: "Choose which parts of your full name to show.",
    pickerFirst: "First name",
    pickerLast: "Last name",
    pickerPreview: "Your name will be shown as:",
    save: "Save",
    saving: "Saving…",
    cancel: "Cancel",
    onIntro: "Your name is confirmed. The blue ID card appears by your name everywhere on Theta.",
    legalName: "Full name",
    shownName: "Shown name",
    change: "Change shown name",
    turnOff: "Turn off",
    turningOff: "Turning off…",
    turnOffTitle: "Turn off confirmed name?",
    turnOffBody:
      "Your name becomes ordinary text again, which you write yourself. But you can't change it for the next 30 days.",
    failed: "That didn't work. Please try again.",
    saved: "Your shown name is saved.",

    fetching: "Getting your name from MitID…",
    backToSettings: "Back to settings",

    nameLockedVerified: "Your name is confirmed, so you change it under",
    nameLockedVerifiedLink: "Confirmed name",
  },
  kl: {
    verifiedPerson: "Verificeret person",
    verifiedWithMitid: "Verificeret med MitID",
    verifiedByTheta: "Verificeret af Theta",
    personPromise: "Theta har tjekket, at der står en rigtig person bag profilen.",
    nameConfirmed: "Navn bekræftet",
    /** After a name, read out as part of it: "Arne Kristensen, navn bekræftet". */
    nameConfirmedSpoken: ", navn bekræftet",
    namePromise:
      "Navnet er tjekket mod MitID eller legitimation. Det viste navn er en del af personens fulde navn.",
    nameSourceMitid: "Navnet er bekræftet med MitID.",
    nameSourceTheta: "Navnet er bekræftet af Theta ud fra legitimation.",
    fullName: (name: string) => `Fulde navn: ${name}`,
    readMore: "Læs mere",
    aboutVerifiedPerson: "Om Verificeret person",
    aboutNameConfirmed: "Om Navn bekræftet",

    heading: "Bekræftet navn",
    offIntro:
      "Med Bekræftet navn står der et lille blåt id-kort ved dit navn. Det viser andre, at dit navn er en del af dit rigtige, fulde navn fra MitID.",
    turnOn: "Vis bekræftet navn",
    thetaOff:
      "Theta kan bekræfte dit navn ud fra din legitimation. Skriv til admin@theta.dk, eller spørg ved dit næste møde med Theta.",
    pickerIntro: "Vælg, hvilke dele af dit fulde navn der skal vises.",
    pickerFirst: "Fornavn",
    pickerLast: "Efternavn",
    pickerPreview: "Dit navn bliver vist sådan:",
    save: "Gem",
    saving: "Gemmer…",
    cancel: "Annuller",
    onIntro: "Dit navn er bekræftet. Det blå id-kort står ved dit navn overalt på Theta.",
    legalName: "Fulde navn",
    shownName: "Vist navn",
    change: "Skift viste navn",
    turnOff: "Slå fra",
    turningOff: "Slår fra…",
    turnOffTitle: "Slå Bekræftet navn fra?",
    turnOffBody:
      "Dit navn bliver almindelig tekst igen, som du selv skriver. Men du kan ikke ændre det de næste 30 dage.",
    failed: "Det lykkedes ikke. Prøv igen.",
    saved: "Dit viste navn er gemt.",

    fetching: "Henter dit navn fra MitID…",
    backToSettings: "Tilbage til indstillinger",

    nameLockedVerified: "Dit navn er bekræftet, så du skifter det under",
    nameLockedVerifiedLink: "Bekræftet navn",
  },
  klPending: [
    "verifiedPerson", "verifiedWithMitid", "verifiedByTheta", "personPromise", "nameConfirmed", "nameConfirmedSpoken", "namePromise",
    "nameSourceMitid", "nameSourceTheta", "fullName", "readMore", "aboutVerifiedPerson", "aboutNameConfirmed",
    "heading", "offIntro", "turnOn", "thetaOff", "pickerIntro", "pickerFirst", "pickerLast", "pickerPreview",
    "save", "saving", "cancel", "onIntro", "legalName", "shownName", "change", "turnOff", "turningOff",
    "turnOffTitle", "turnOffBody", "failed", "saved", "fetching", "backToSettings", "nameLockedVerified",
    "nameLockedVerifiedLink",
  ],
});
